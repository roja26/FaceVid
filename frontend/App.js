import React, { useState, useEffect, useRef, useCallback } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Alert,
  TextInput,
  SafeAreaView,
  StatusBar,
  Animated,
  Dimensions,
  Modal,
} from "react-native";
import { Camera, CameraView } from "expo-camera";
import * as FileSystem from "expo-file-system/legacy";
import * as Device from "expo-device";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Ionicons } from "@expo/vector-icons";

// ─── CONFIG ──────────────────────────────────────────────────────────────────
const SERVER_IP   = "10.241.88.127"; // ← Your laptop's local IP
const SERVER_PORT = 8765;
const VIDEO_DURATION_MS = 6000; // T = 5 seconds + buffer for processing delay
const BASE_URL = "https://b0f8-14-139-82-6.ngrok-free.app";
// ─────────────────────────────────────────────────────────────────────────────

// ─── CAMERA DEFAULTS ─────────────────────────────────────────────────────────
// These are the default camera settings used when no override is sent by server.
// The user can change them via the live Camera Settings screen (hamburger ☰ icon).
const DEFAULT_CAM_SETTINGS = {
  facing:         "back",   // "front" | "back"
  zoom:           0,        // 0.0 – 1.0
  autofocus:      "on",     // "on" | "off"
  pictureQuality: 0.92,     // 0.0 – 1.0  (photo)
  videoQuality:   "720p",   // "480p" | "720p" | "1080p" | "2160p"
  flash:          "off",    // "off" | "on" | "auto"  (photo flash)
//   torchEnabled:   false,    // boolean — video torch
};
// ─────────────────────────────────────────────────────────────────────────────

const DEFAULT_DEVICE_NAME = Device.deviceName || Device.modelName || "UnknownDevice";

export default function App() {
  const [hasPermission, setHasPermission]     = useState(null);
  const [deviceName, setDeviceName]           = useState(DEFAULT_DEVICE_NAME);
  const [deviceNameEdit, setDeviceNameEdit]   = useState(DEFAULT_DEVICE_NAME);
  const [showDeviceModal, setShowDeviceModal] = useState(false);
  const [personId, setPersonId]               = useState("");
  const [isConnected, setIsConnected]         = useState(false);
  const [isRecording, setIsRecording]         = useState(false);
  const [isUploading, setIsUploading]         = useState(false);
  const [cameraVisible, setCameraVisible]     = useState(false);
  const [statusMsg, setStatusMsg]             = useState("Disconnected");
  const [countdown, setCountdown]             = useState(null);
  const [lastSaved, setLastSaved]             = useState(null);

  // ── Camera settings state ─────────────────────────────────────────────────
  const [camSettings, setCamSettings]               = useState(DEFAULT_CAM_SETTINGS);
  // showCamSettingsCamera = live camera is open for settings preview
  const [showCamSettingsCamera, setShowCamSettingsCamera] = useState(false);
  // Draft used while settings camera is open — committed on Done/close
  const [camDraft, setCamDraft]                     = useState(DEFAULT_CAM_SETTINGS);
  // Current capture mode: "video" | "photo" — set by the incoming command
  const [captureMode, setCaptureMode]               = useState("video");
  // Which expandable tray is open: null | "zoom" | "resolution" | "quality"
  const [activeTray, setActiveTray]                 = useState(null);
  // ─────────────────────────────────────────────────────────────────────────

  const cameraRef       = useRef(null);
  const settingsCamRef  = useRef(null);
  const wsRef           = useRef(null);
  const recordingRef    = useRef(false);
  const countdownRef    = useRef(null);

  const pulseAnim = useRef(new Animated.Value(1)).current;
  const dotAnim   = useRef(new Animated.Value(0)).current;
  const fadeAnim  = useRef(new Animated.Value(0)).current;

  // ── Permissions ──────────────────────────────────────────────────────────────
  useEffect(() => {
    (async () => {
    //   Load saved device name from storage
    //   try {
    //     const savedDeviceName = await AsyncStorage.getItem('deviceName');
    //     if (savedDeviceName) {
    //       setDeviceName(savedDeviceName);
    //       setDeviceNameEdit(savedDeviceName);
    //     }
    //   } catch (e) {
    //     console.log('Error loading device name:', e);
    //   }

      // Load saved camera settings
      try {
        const saved = await AsyncStorage.getItem("camSettings");
        if (saved) {
          const parsed = JSON.parse(saved);
          setCamSettings(parsed);
          setCamDraft(parsed);
        }
      } catch (e) {
        console.log("Error loading cam settings:", e);
      }

      const { status }    = await Camera.requestCameraPermissionsAsync();
      const { status: m } = await Camera.requestMicrophonePermissionsAsync();
      setHasPermission(status === "granted" && m === "granted");
    })();
    Animated.timing(fadeAnim, { toValue: 1, duration: 600, useNativeDriver: true }).start();
    return () => disconnectWS();
  }, []);

  // ── Recording pulse ───────────────────────────────────────────────────────────
  useEffect(() => {
    if (isRecording) {
      const pulse = Animated.loop(
        Animated.sequence([
          Animated.timing(pulseAnim, { toValue: 1.25, duration: 500, useNativeDriver: true }),
          Animated.timing(pulseAnim, { toValue: 1,    duration: 500, useNativeDriver: true }),
        ])
      );
      const blink = Animated.loop(
        Animated.sequence([
          Animated.timing(dotAnim, { toValue: 1, duration: 600, useNativeDriver: true }),
          Animated.timing(dotAnim, { toValue: 0, duration: 600, useNativeDriver: true }),
        ])
      );
      pulse.start(); blink.start();
      return () => { pulse.stop(); blink.stop(); };
    } else {
      pulseAnim.setValue(1);
      dotAnim.setValue(0);
    }
  }, [isRecording]);

  // ── WebSocket ─────────────────────────────────────────────────────────────────
  const connectWS = useCallback(() => {
    setStatusMsg("Connecting...");
    // Reset person ID when connecting
    setPersonId("");
    const ws = new WebSocket(`ws://${SERVER_IP}:${SERVER_PORT}/ws`);
    // const ws = new WebSocket(`${BASE_URL.replace("https", "wss")}/ws`); // wifi

    ws.onopen = () => {
      ws.send(JSON.stringify({ type: "register", deviceName: deviceName, personId: "pending" }));
      setIsConnected(true);
      setStatusMsg(`Connected · ${deviceName}`);
    };
    ws.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data);
        if (msg.type === "capture") {
          // Legacy capture — treated as video capture
          handleCaptureCommand(msg.personId || null, "video", msg.facing || null);
        }
        else if (msg.type === "vCapture") {
          // Video capture command: { type:"vCapture", personId, facing:"front"|"back" }
          handleCaptureCommand(msg.personId || null, "video", msg.facing || null);
        }
        else if (msg.type === "pCapture") {
          // Photo capture command: { type:"pCapture", personId, facing:"front"|"back" }
          handleCaptureCommand(msg.personId || null, "photo", msg.facing || null);
        }
        else if (msg.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
      } catch (_) {}
    };
    ws.onerror  = () => { setStatusMsg("Connection error"); setIsConnected(false); };
    ws.onclose  = () => { setIsConnected(false); setStatusMsg("Disconnected"); setPersonId(""); };
    wsRef.current = ws;
  }, [deviceName]);

  const disconnectWS = () => {
    wsRef.current?.close();
    wsRef.current = null;
    setIsConnected(false);
    setStatusMsg("Disconnected");
    setPersonId("");
  };

  // ── Save device name ────────────────────────────────────────────────────────
  const saveDeviceName = async () => {
    const trimmed = deviceNameEdit.trim();
    if (!trimmed) {
      Alert.alert("Invalid", "Device name cannot be empty.");
      return;
    }
    // Persist to storage
    await AsyncStorage.setItem("deviceName", trimmed).catch(e => console.log("Error saving device name:", e));
    setDeviceName(trimmed);
    setDeviceNameEdit(trimmed);
    setShowDeviceModal(false);
    setStatusMsg("Device name updated — reconnecting...");

    // Reconnect WebSocket to apply updated device name
    disconnectWS();
    connectWS();
  };

  // ── Live camera settings helpers ──────────────────────────────────────────
  const openCamSettingsCamera = () => {
    setCamDraft({ ...camSettings });
    setActiveTray(null);
    setShowCamSettingsCamera(true);
  };

  const closeCamSettingsCamera = async () => {
    // Commit draft → live settings and persist to storage
    setCamSettings({ ...camDraft });
    try {
      await AsyncStorage.setItem("camSettings", JSON.stringify(camDraft));
    } catch (e) {
      console.log("Error saving cam settings:", e);
    }
    setShowCamSettingsCamera(false);
    setActiveTray(null);
  };

  const resetCamSettings = () => {
    setCamDraft({ ...DEFAULT_CAM_SETTINGS });
    setActiveTray(null);
  };

  // Toggle a settings tray — only one open at a time
  const toggleTray = (tray) => setActiveTray(prev => prev === tray ? null : tray);
  // ─────────────────────────────────────────────────────────────────────────

  // ── Capture flow ──────────────────────────────────────────────────────────────
  // facing override: null = use camSettings.facing, "front"/"back" = server override
  const handleCaptureCommand = useCallback((id, mode = "video", facingOverride = null) => {
    if (recordingRef.current) return;
    if (id) setPersonId(id);  // Update personId if provided
    setCaptureMode(mode);
    // Apply server-sent facing override into a transient settings snapshot
    if (facingOverride) {
      setCamSettings(prev => ({ ...prev, _facingOverride: facingOverride }));
    } else {
      setCamSettings(prev => { const s = { ...prev }; delete s._facingOverride; return s; });
    }
    setCameraVisible(true);
    if (mode === "video") {
      setTimeout(() => startRecording(id, deviceName), 800);
    } else {
      setTimeout(() => startPhotoCapture(id, deviceName), 800);
    }
  }, [deviceName]);

  // ── Video recording ───────────────────────────────────────────────────────
  const startRecording = async (captureId, updatedDeviceName) => {
    if (!cameraRef.current || recordingRef.current) return;
    recordingRef.current = true;
    setIsRecording(true);

    const totalSec = Math.ceil(VIDEO_DURATION_MS / 1000);
    setCountdown(totalSec);
    countdownRef.current = setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) { clearInterval(countdownRef.current); return 0; }
        return prev - 1;
      });
    }, 1000);

    try {
      const videoData = await cameraRef.current.recordAsync({
        maxDuration: VIDEO_DURATION_MS / 1000,
        quality: camSettings.videoQuality,
      });
      clearInterval(countdownRef.current);
      setCountdown(null); setIsRecording(false);
      recordingRef.current = false; setCameraVisible(false);
      if (videoData?.uri) await uploadFile(videoData.uri, captureId, updatedDeviceName, "video");
    } catch (err) {
      clearInterval(countdownRef.current);
      setCountdown(null); setIsRecording(false);
      recordingRef.current = false; setCameraVisible(false);
      setStatusMsg("Recording failed");
    }
  };

  // ── Photo capture ─────────────────────────────────────────────────────────
  const startPhotoCapture = async (captureId, updatedDeviceName) => {
    if (!cameraRef.current || recordingRef.current) return;
    recordingRef.current = true; // Reuse flag to block double-trigger

    try {
      const photoData = await cameraRef.current.takePictureAsync({
        quality: camSettings.pictureQuality,
        // skipProcessing: false — keep EXIF/metadata
      });
      recordingRef.current = false;
      setCameraVisible(false);
      if (photoData?.uri) await uploadFile(photoData.uri, captureId, updatedDeviceName, "photo");
    } catch (err) {
      recordingRef.current = false;
      setCameraVisible(false);
      setStatusMsg("Photo capture failed");
    }
  };

  // ── Upload (video or photo) ───────────────────────────────────────────────
  const uploadFile = async (uri, id, updatedDeviceName, fileType = "video") => {
    setIsUploading(true);
    setStatusMsg("Uploading...");
    const uploadPersonId = id || personId || "unknown";
    const safeName = `${updatedDeviceName}_${uploadPersonId}`.replace(/[^a-zA-Z0-9_-]/g, "-");
    const ext = fileType === "photo" ? "jpg" : "mp4";
    const filename = `${safeName}.${ext}`;
    const fieldName = fileType === "photo" ? "photo" : "video";
    try {
      const response = await FileSystem.uploadAsync(
        `http://${SERVER_IP}:${SERVER_PORT}/upload`, uri, {
        // `${BASE_URL}/upload`, uri, { // wifi
          httpMethod: "POST",
          uploadType: FileSystem.FileSystemUploadType.MULTIPART,
          fieldName,
          parameters: {
            deviceName: updatedDeviceName,
            personId: uploadPersonId,
            filename,
            fileType,
          },
          headers: { Accept: "application/json" },
        }
      );
      if (response.status === 200) {
        setLastSaved(filename);
        setStatusMsg(`Saved: ${filename}`);
        setPersonId(""); // Clear person ID after successful upload
        if (wsRef.current?.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({
            type: "upload_done", filename,
            deviceName: updatedDeviceName, personId: uploadPersonId,
            fileType,
          }));
        }
      } else {
        setStatusMsg("Upload failed — server error");
      }
    } catch {
      setStatusMsg("Upload failed — network error");
    } finally {
      setIsUploading(false);
    }
  };

  const manualCapture = () => {
    if (!isConnected) { Alert.alert("Not connected", "Connect to server first."); return; }
    if (!personId) { Alert.alert("No personId", "Waiting for personId from server."); return; }
    handleCaptureCommand(personId, captureMode, null);
  };

  // Effective facing for actual capture: server override wins, else user setting
  const effectiveFacing = camSettings._facingOverride || camSettings.facing;

  // Zoom level label for display
  const zoomLabel = (z) =>
    z === 0     ? "1×"
    : z <= 0.20 ? "2×"
    : z <= 0.28 ? "3×"
    : z <= 0.45 ? "5×"
    : "Max";

  // ── Permission screens ────────────────────────────────────────────────────────
  if (hasPermission === null) {
    return (
      <View style={styles.center}>
        <Text style={styles.permText}>Requesting permissions...</Text>
      </View>
    );
  }
  if (hasPermission === false) {
    return (
      <View style={styles.center}>
        <Text style={styles.permText}>Camera & microphone access required.{"\n"}Enable in Settings.</Text>
      </View>
    );
  }

  // ─────────────────────────────────────────────────────────────────────────────
  // ── Live Camera Settings Screen ──────────────────────────────────────────────
  // Opens when user taps ☰ on the home screen.
  // Full-screen live camera feed with native-app-style HUD overlay controls.
  // All changes apply instantly to the preview.
  // Tap "Done" to commit to storage and return home.
  // ─────────────────────────────────────────────────────────────────────────────
  if (showCamSettingsCamera) {
    const d = camDraft; // shorthand for draft settings

    return (
      <View style={styles.cameraContainer}>
        <StatusBar hidden />

        {/* Live camera preview — reflects draft settings in real time */}
        <CameraView
          ref={settingsCamRef}
          style={StyleSheet.absoluteFill}
          mode="picture"
          facing={d.facing}
          zoom={d.zoom}
          autofocus={d.autofocus}
          flash={d.flash}
        //   enableTorch={d.torchEnabled}
        />

        {/* Grid overlay — same as capture view */}
        <View style={styles.gridContainer} pointerEvents="none">
          <View style={styles.verticalLine} />
          <View style={[styles.verticalLine, { left: "33.33%" }]} />
          <View style={[styles.verticalLine, { left: "66.66%" }]} />
          <View style={styles.horizontalLine} />
          <View style={[styles.horizontalLine, { top: "33.33%" }]} />
          <View style={[styles.horizontalLine, { top: "66.66%" }]} />
        </View>

        {/* Corner brackets */}
        <View style={styles.cornerTL} pointerEvents="none" />
        <View style={styles.cornerTR} pointerEvents="none" />
        <View style={styles.cornerBL} pointerEvents="none" />
        <View style={styles.cornerBR} pointerEvents="none" />

        {/* ══════════════════════════════════════════════════════════
            TOP BAR  —  ✕ close · CAMERA SETTINGS title · ↺ reset
            ══════════════════════════════════════════════════════════ */}
        <View style={cs.topBar}>
          <TouchableOpacity style={cs.topIconBtn} onPress={closeCamSettingsCamera}>
            <Text style={cs.topIconText}><Ionicons name="close" size={24} color="white" /></Text>
          </TouchableOpacity>

          <Text style={cs.topTitle}>CAMERA SETTINGS</Text>

          <TouchableOpacity style={[cs.topIconBtn, { backgroundColor: "rgba(220,38,38,0.65)" }]} onPress={resetCamSettings}>
            <Text style={cs.topIconText}><Ionicons name="refresh" size={24} color="white" /></Text>
          </TouchableOpacity>
        </View>

        {/* ══════════════════════════════════════════════════════════
            RIGHT RAIL  —  one-tap toggle buttons (iOS Camera style)
            ══════════════════════════════════════════════════════════ */}
        <View style={cs.rightRail}>

          {/* Flash — cycles off → on → auto */}
          <TouchableOpacity
            style={[cs.railBtn, d.flash !== "off" && cs.railBtnOn]}
            onPress={() => {
              const order = ["off", "on", "auto"];
              const next  = order[(order.indexOf(d.flash) + 1) % order.length];
              setCamDraft(s => ({ ...s, flash: next }));
            }}
          >
            <Text style={{fontSize:   20, color: "#fff", lineHeight: 24, marginLeft: 6}}><Ionicons name="flash" size={24} color="white" /> </Text>
            <Text style={[cs.railLabel, d.flash !== "off" && cs.railLabelOn]}>
              {d.flash === "off" ? "Off" : d.flash === "on" ? "On" : "Auto"}
            </Text>
          </TouchableOpacity>

          {/* Flip camera */}
          <TouchableOpacity
            style={cs.railBtn}
            onPress={() => setCamDraft(s => ({ ...s, facing: s.facing === "back" ? "front" : "back" }))}
          >
            <Text style={cs.railIcon}><Ionicons name="camera-reverse" size={24} color="white" /></Text>
            <Text style={cs.railLabel}>{d.facing === "back" ? "Rear" : "Front"}</Text>
          </TouchableOpacity>

          {/* Autofocus */}
          <TouchableOpacity
            style={[cs.railBtn, d.autofocus === "on" && cs.railBtnOn]}
            onPress={() => setCamDraft(s => ({ ...s, autofocus: s.autofocus === "on" ? "off" : "on" }))}
          >
            <Text style={[cs.railIcon, { fontSize: 14, fontWeight: "900" }]}>AF</Text>
            <Text style={[cs.railLabel, d.autofocus === "on" && cs.railLabelOn]}>
              {d.autofocus === "on" ? "On" : "Off"}
            </Text>
          </TouchableOpacity>

          {/* Torch */}
          {/* <TouchableOpacity
            style={[cs.railBtn, d.torchEnabled && cs.railBtnOn]}
            onPress={() => setCamDraft(s => ({ ...s, torchEnabled: !s.torchEnabled }))}
          >
            <Text style={cs.railIcon}>🔦</Text>
            <Text style={[cs.railLabel, d.torchEnabled && cs.railLabelOn]}>
              {d.torchEnabled ? "On" : "Off"}
            </Text>
          </TouchableOpacity> */}

        </View>

        {/* ══════════════════════════════════════════════════════════
            BOTTOM HUD
            ══════════════════════════════════════════════════════════ */}
        <View style={cs.bottomHud}>

          {/* ── Expandable tray — shown above bottom row ── */}

          {activeTray === "zoom" && (
            <View style={cs.tray}>
              <Text style={cs.trayTitle}>ZOOM</Text>
              <View style={cs.trayRow}>
                {[
                  { label: "1×",   val: 0 },
                  { label: "2×",   val: 0.20 },
                  { label: "3×",   val: 0.28 },
                  { label: "5×",   val: 0.45 },
                  { label: "Max",  val: 1.0 },
                ].map(({ label, val }) => (
                  <TouchableOpacity
                    key={label}
                    style={[cs.trayPill, Math.abs(d.zoom - val) < 0.01 && cs.trayPillActive]}
                    onPress={() => setCamDraft(s => ({ ...s, zoom: val }))}
                  >
                    <Text style={[cs.trayPillText, Math.abs(d.zoom - val) < 0.01 && cs.trayPillTextActive]}>
                      {label}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          )}

          {activeTray === "resolution" && (
            <View style={cs.tray}>
              <Text style={cs.trayTitle}>VIDEO RESOLUTION</Text>
              <View style={cs.trayRow}>
                {[
                  { label: "480p",  sub: "SD",   val: "480p" },
                  { label: "720p",  sub: "HD",   val: "720p" },
                  { label: "1080p", sub: "FHD",  val: "1080p" },
                  { label: "4K",    sub: "2160p", val: "2160p" },
                ].map(({ label, sub, val }) => (
                  <TouchableOpacity
                    key={val}
                    style={[cs.trayPill, cs.trayPillWide, d.videoQuality === val && cs.trayPillActive]}
                    onPress={() => setCamDraft(s => ({ ...s, videoQuality: val }))}
                  >
                    <Text style={[cs.trayPillText, d.videoQuality === val && cs.trayPillTextActive]}>
                      {label}
                    </Text>
                    <Text style={[cs.trayPillSub, d.videoQuality === val && { color: "rgba(0,0,0,0.5)" }]}>
                      {sub}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          )}

          {activeTray === "quality" && (
            <View style={cs.tray}>
              <Text style={cs.trayTitle}>PHOTO QUALITY</Text>
              <View style={cs.trayRow}>
                {[
                  { label: "50%",  val: 0.5 },
                  { label: "75%",  val: 0.75 },
                  { label: "85%",  val: 0.85 },
                  { label: "92%",  val: 0.92 },
                  { label: "100%", val: 1.0 },
                ].map(({ label, val }) => (
                  <TouchableOpacity
                    key={label}
                    style={[cs.trayPill, Math.abs(d.pictureQuality - val) < 0.01 && cs.trayPillActive]}
                    onPress={() => setCamDraft(s => ({ ...s, pictureQuality: val }))}
                  >
                    <Text style={[cs.trayPillText, Math.abs(d.pictureQuality - val) < 0.01 && cs.trayPillTextActive]}>
                      {label}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          )}

          {/* ── Bottom row — small icon buttons + Done ── */}
          <View style={cs.bottomRow}>

            {/* Zoom */}
            <TouchableOpacity
              style={[cs.hudBtn, activeTray === "zoom" && cs.hudBtnActive]}
              onPress={() => toggleTray("zoom")}
            >
              <Text style={[cs.hudBtnIcon, activeTray === "zoom" && cs.hudBtnIconActive]}>⊕</Text>
              <Text style={[cs.hudBtnLabel, activeTray === "zoom" && cs.hudBtnLabelActive]}>
                {zoomLabel(d.zoom)}
              </Text>
            </TouchableOpacity>

            {/* Video resolution */}
            <TouchableOpacity
              style={[cs.hudBtn, activeTray === "resolution" && cs.hudBtnActive]}
              onPress={() => toggleTray("resolution")}
            >
              <Text style={[cs.hudBtnIcon, activeTray === "resolution" && cs.hudBtnIconActive]}>▣</Text>
              <Text style={[cs.hudBtnLabel, activeTray === "resolution" && cs.hudBtnLabelActive]}>
                {d.videoQuality === "2160p" ? "4K" : d.videoQuality}
              </Text>
            </TouchableOpacity>

            {/* Photo quality */}
            <TouchableOpacity
              style={[cs.hudBtn, activeTray === "quality" && cs.hudBtnActive]}
              onPress={() => toggleTray("quality")}
            >
              <Text style={[cs.hudBtnIcon, activeTray === "quality" && cs.hudBtnIconActive]}>◎</Text>
              <Text style={[cs.hudBtnLabel, activeTray === "quality" && cs.hudBtnLabelActive]}>
                {Math.round(d.pictureQuality * 100)}%
              </Text>
            </TouchableOpacity>

            {/* Done */}
            {/* <TouchableOpacity style={cs.doneBtn} onPress={closeCamSettingsCamera}>
              <Text style={cs.doneBtnText}>Done</Text>
            </TouchableOpacity> */}

          </View>
        </View>

      </View>
    );
  }

  // ── Capture camera overlay ────────────────────────────────────────────────────
  if (cameraVisible) {
    return (
      <View style={styles.cameraContainer}>
        <StatusBar hidden />
        <CameraView
          ref={cameraRef}
          style={StyleSheet.absoluteFill}
          mode={captureMode === "photo" ? "picture" : "video"}
          facing={effectiveFacing}
          zoom={camSettings.zoom}
          autofocus={camSettings.autofocus}
          flash={captureMode === "photo" ? camSettings.flash : "off"}
        //   enableTorch={captureMode === "video" ? camSettings.torchEnabled : false}
        />

        {/* Grid Overlay */}
        <View style={styles.gridContainer}>
          {/* Vertical lines */}
          <View style={styles.verticalLine} />
          <View style={[styles.verticalLine, { left: "33.33%" }]} />
          <View style={[styles.verticalLine, { left: "66.66%" }]} />

          {/* Horizontal lines */}
          <View style={styles.horizontalLine} />
          <View style={[styles.horizontalLine, { top: "33.33%" }]} />
          <View style={[styles.horizontalLine, { top: "66.66%" }]} />
        </View>

        {/* Mode badge */}
        <View style={[styles.recRow, { gap: 8 }]}>
          {captureMode === "video" ? (
            <>
              <Animated.View style={[styles.recDot, { opacity: dotAnim }]} />
              <Text style={styles.recText}>REC</Text>
              {countdown !== null && (
                <View style={styles.countdownBadge}>
                  <Text style={styles.countdownText}>{countdown}s</Text>
                </View>
              )}
            </>
          ) : (
            <>
              <View style={[styles.recDot, { backgroundColor: "#facc15" }]} />
              <Text style={styles.recText}>PHOTO</Text>
            </>
          )}
        </View>

        {/* Facing indicator */}
        <View style={styles.facingBadge}>
          <Text style={styles.facingBadgeText}>
            {effectiveFacing === "front" ? "⬤ FRONT" : "⬤ BACK"}
          </Text>
        </View>

        <View style={styles.cornerTL} />
        <View style={styles.cornerTR} />
        <View style={styles.cornerBL} />
        <View style={styles.cornerBR} />

        <Text style={styles.cameraHint}>
          {captureMode === "video"
            ? `Auto-stops in ${Math.ceil(VIDEO_DURATION_MS / 1000)}s`
            : "Capturing photo..."}
        </Text>
      </View>
    );
  }

  // ── Home screen ───────────────────────────────────────────────────────────────
  return (
    <SafeAreaView style={styles.safe}>
      <StatusBar barStyle="dark-content" backgroundColor="#f5f5f0" />
      <Animated.View style={[styles.container, { opacity: fadeAnim }]}>

        {/* Header — title centred, hamburger ☰ top-right */}
        <View style={styles.header}>
          {/* Left spacer to keep title centred */}
          <View style={{ width: 0 }} />

          <View style={{ flex: 1, alignItems: "flex-start" }}>
            <Text style={styles.appTitle}>FaceVid</Text>
            <Text style={styles.appSubtitle}>synchronized capture</Text>
          </View>

          {/* ☰ Camera settings button */}
          <TouchableOpacity
            style={styles.hamburgerBtn}
            onPress={openCamSettingsCamera}
            activeOpacity={0.7}
          >
            <View style={styles.hamburgerLine} />
            <View style={styles.hamburgerLine} />
            <View style={styles.hamburgerLine} />
          </TouchableOpacity>
        </View>

        {/* Status pill */}
        <View style={[styles.statusPill, isConnected ? styles.statusPillOn : styles.statusPillOff]}>
          <View style={[styles.statusDot, { backgroundColor: isConnected ? "#16a34a" : "#dc2626" }]} />
          <Text style={[styles.statusText, { color: isConnected ? "#16a34a" : "#dc2626" }]} numberOfLines={1}>
            {isUploading ? "⬆  " + statusMsg : statusMsg}
          </Text>
        </View>

        {/* Device card */}
        <View style={styles.card}>
          <View style={styles.cardHeader}>
            <Text style={styles.cardLabel}>DEVICE</Text>
            {/* {!isConnected && (
              <TouchableOpacity 
                onPress={() => {
                  setDeviceNameEdit(deviceName);
                  setShowDeviceModal(true);
                }}
                style={styles.editBadge}
              >
                <Text style={styles.editBadgeText}>Edit</Text>
              </TouchableOpacity>
            )} */}
          </View>
          <Text style={[styles.cardValue, isConnected && { color: "#9ca3af" }]}>
            {deviceName}
          </Text>
          {isConnected && (
            <Text style={styles.cardHint}>Locked while connected</Text>
          )}
        </View>

        {/* Person ID (set by backend) */}
        <View style={styles.card}>
          <Text style={styles.cardLabel}>PERSON ID</Text>
          <Text style={[styles.cardValue, { color: personId ? "#1a1a1a" : "#9ca3af" }]}>
            {personId || "Awaiting command..."}
          </Text>
        </View>

        {/* Camera settings summary card — tap opens live settings camera */}
        {/* <TouchableOpacity style={[styles.card, { marginBottom: 12 }]} onPress={openCamSettingsCamera} activeOpacity={0.8}>
          <View style={styles.cardHeader}>
            <Text style={styles.cardLabel}>CAMERA SETTINGS</Text>
            <View style={styles.editBadge}>
              <Text style={styles.editBadgeText}>Live Preview ›</Text>
            </View>
          </View>
          <View style={styles.camSummaryRow}>
            <Text style={styles.camSummaryPill}>
              {camSettings.facing === "back" ? "📷 Rear" : "🤳 Front"}
            </Text>
            <Text style={styles.camSummaryPill}>🎬 {camSettings.videoQuality === "2160p" ? "4K" : camSettings.videoQuality}</Text>
            <Text style={styles.camSummaryPill}>⊕ {zoomLabel(camSettings.zoom)}</Text>
            <Text style={styles.camSummaryPill}>AF {camSettings.autofocus}</Text>
            {camSettings.torchEnabled && <Text style={styles.camSummaryPill}>🔦 On</Text>}
            {camSettings.flash !== "off"  && <Text style={styles.camSummaryPill}>⚡ {camSettings.flash}</Text>}
          </View>
        </TouchableOpacity> */}

        {/* Connect button */}
        <TouchableOpacity
          style={[styles.connectBtn, isConnected && styles.connectBtnActive]}
          onPress={isConnected ? disconnectWS : connectWS}
          activeOpacity={0.8}
        >
          <Text style={[styles.connectBtnText, isConnected && styles.connectBtnTextActive]}>
            {isConnected ? "Disconnect" : "Connect to Server"}
          </Text>
        </TouchableOpacity>

        {/* Capture button */}
        <View style={styles.captureSection}>
          <Animated.View style={[styles.captureRing, {
            transform: [{ scale: pulseAnim }],
            borderColor: isRecording ? "#dc2626" : isConnected ? "#16a34a" : "#d1d5db",
          }]}>
            <TouchableOpacity
              style={[styles.captureBtn, {
                backgroundColor: isRecording ? "#dc2626" : isConnected ? "#16a34a" : "#e5e7eb",
              }]}
              onPress={manualCapture}
              disabled={isRecording || isUploading || !personId}
              activeOpacity={0.85}
            >
              <Text style={[styles.captureIcon, { color: isConnected && personId ? "#fff" : "#9ca3af" }]}>
                {isRecording ? "■" : isUploading ? "↑" : "●"}
              </Text>
            </TouchableOpacity>
          </Animated.View>

          <Text style={styles.captureLabel}>
            {isRecording
              ? "Recording..."
              : isUploading
              ? "Uploading..."
              : !isConnected
              ? "Connect first to enable capture"
              : !personId
              ? "Waiting for personId from server..."
              : "Tap to capture"}
          </Text>
        </View>

        {/* Last saved */}
        {lastSaved && (
          <View style={styles.savedRow}>
            <Text style={styles.savedIcon}>✓</Text>
            <Text style={styles.savedText} numberOfLines={1}>{lastSaved}</Text>
          </View>
        )}

        {/* Footer */}
        <Text style={styles.footer}>{SERVER_IP}:{SERVER_PORT}</Text>

        {/* Device Name Modal */}
        <Modal
          visible={showDeviceModal}
          transparent
          animationType="slide"
          onRequestClose={() => setShowDeviceModal(false)}
        >
          <View style={styles.modalOverlay}>
            <View style={styles.modalContent}>
              <Text style={styles.modalTitle}>Edit Device Name</Text>
              
              <TextInput
                style={styles.modalInput}
                placeholder="Enter device name"
                placeholderTextColor="#ccc"
                value={deviceNameEdit}
                onChangeText={setDeviceNameEdit}
                autoFocus
                maxLength={50}
              />

              <View style={styles.modalButtonRow}>
                <TouchableOpacity
                  style={[styles.modalBtn, styles.modalBtnCancel]}
                  onPress={() => setShowDeviceModal(false)}
                >
                  <Text style={styles.modalBtnTextCancel}>Cancel</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.modalBtn, styles.modalBtnSave]}
                  onPress={saveDeviceName}
                >
                  <Text style={styles.modalBtnTextSave}>Save</Text>
                </TouchableOpacity>
              </View>
            </View>
          </View>
        </Modal>

      </Animated.View>
    </SafeAreaView>
  );
}

// ─── STYLES — home screen & shared ───────────────────────────────────────────
const styles = StyleSheet.create({
  safe:   { flex: 1, backgroundColor: "#f5f5f0" },
  center: { flex: 1, backgroundColor: "#f5f5f0", justifyContent: "center", alignItems: "center", padding: 32 },
  permText: { color: "#555", fontSize: 15, textAlign: "center", lineHeight: 24 },

  container: {
    flex: 1,
    paddingHorizontal: 24,
    paddingTop: 48,
    paddingBottom: 32,
  },

  // Grid lines (shared by all camera views)
  gridContainer: {
    position: "absolute",
    top: 0, right: 0, bottom: 0, left: 0,
  },
  verticalLine: {
    position: "absolute",
    top: 0, bottom: 0,
    width: 1,
    backgroundColor: "rgba(255,255,255,0.4)",
  },
  horizontalLine: {
    position: "absolute",
    left: 0, right: 0,
    height: 1,
    backgroundColor: "rgba(255,255,255,0.4)",
  },

  // Header
  header: {
    flexDirection: "row",
    alignItems: "center",
    marginBottom: 32,
  },
  appTitle:    { fontSize: 36, fontWeight: "800", color: "#1a1a1a", letterSpacing: 3 },
  appSubtitle: { fontSize: 11, color: "#aaa", letterSpacing: 5, marginTop: 4, textTransform: "uppercase" },

  // ── Hamburger button ──────────────────────────────────────────────────────
  hamburgerBtn: {
    width: 44,
    height: 44,
    justifyContent: "center",
    alignItems: "flex-end",
    paddingRight: 2,
  },
  hamburgerLine: {
    width: 22,
    height: 2.5,
    borderRadius: 2,
    backgroundColor: "#1a1a1a",
    marginBottom: 4,
  },

  // Status pill
  statusPill: {
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "center",
    borderRadius: 20,
    paddingHorizontal: 16,
    paddingVertical: 8,
    marginBottom: 24,
    borderWidth: 1,
  },
  statusPillOn:  { backgroundColor: "#f0fdf4", borderColor: "#bbf7d0" },
  statusPillOff: { backgroundColor: "#fff1f2", borderColor: "#fecdd3" },
  statusDot:  { width: 7, height: 7, borderRadius: 4, marginRight: 8 },
  statusText: { fontSize: 13, fontWeight: "500" },

  // Cards
  card: {
    backgroundColor: "#fff",
    borderRadius: 12,
    padding: 16,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: "#e5e7eb",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.04,
    shadowRadius: 4,
    elevation: 1,
  },
  cardHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    marginBottom: 6,
  },
  cardLabel: { fontSize: 10, color: "#9ca3af", letterSpacing: 3 },
  cardValue: { fontSize: 15, color: "#1a1a1a", fontWeight: "600" },
  cardHint: { fontSize: 10, color: "#d1d5db", marginTop: 4, fontStyle: "italic" },

  editBadge: {
    backgroundColor: "#f3f4f6",
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
  },
  editBadgeText: {
    fontSize: 10,
    color: "#1a1a1a",
    fontWeight: "600",
  },

  // Camera settings summary row in card
  camSummaryRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    marginTop: 4,
  },
  camSummaryPill: {
    fontSize: 11,
    color: "#6b7280",
    backgroundColor: "#f3f4f6",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 5,
    overflow: "hidden",
  },

  // Connect
  connectBtn: {
    backgroundColor: "#1a1a1a",
    borderRadius: 12,
    paddingVertical: 15,
    alignItems: "center",
    marginTop: 4,
    marginBottom: 36,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.12,
    shadowRadius: 6,
    elevation: 3,
  },
  connectBtnActive:     { backgroundColor: "#fff", borderWidth: 1.5, borderColor: "#dc2626", shadowOpacity: 0 },
  connectBtnText:       { color: "#fff", fontSize: 14, fontWeight: "700", letterSpacing: 1 },
  connectBtnTextActive: { color: "#dc2626" },

  // Capture ring button
  captureSection: { alignItems: "center", marginBottom: 28 },
  captureRing: {
    width: 108,
    height: 108,
    borderRadius: 54,
    borderWidth: 2.5,
    justifyContent: "center",
    alignItems: "center",
    marginBottom: 14,
    backgroundColor: "#fff",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.09,
    shadowRadius: 10,
    elevation: 4,
  },
  captureBtn: {
    width: 86,
    height: 86,
    borderRadius: 43,
    justifyContent: "center",
    alignItems: "center",
  },
  captureIcon:  { fontSize: 28 },
  captureLabel: { color: "#9ca3af", fontSize: 12, textAlign: "center", letterSpacing: 0.3, paddingHorizontal: 20 },

  // Last saved row
  savedRow: {
    flexDirection: "row",
    alignItems: "center",
    backgroundColor: "#f0fdf4",
    borderRadius: 10,
    padding: 12,
    borderWidth: 1,
    borderColor: "#bbf7d0",
    marginBottom: 16,
  },
  savedIcon: { color: "#16a34a", fontSize: 14, marginRight: 8 },
  savedText: { color: "#16a34a", fontSize: 12, fontWeight: "600", flex: 1 },

  // Footer
  footer: { textAlign: "center", color: "#d1d5db", fontSize: 11, letterSpacing: 1, marginTop: "auto" },

  // ── Camera views (shared) ─────────────────────────────────────────────────
  cameraContainer: { flex: 1, backgroundColor: "#000" },

  recRow: {
    position: "absolute", top: 60, left: 0, right: 0,
    flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8,
  },
  recDot:  { width: 11, height: 11, borderRadius: 6, backgroundColor: "#ef4444" },
  recText: { color: "#fff", fontWeight: "900", fontSize: 15, letterSpacing: 4 },
  countdownBadge: {
    backgroundColor: "rgba(239,68,68,0.85)",
    borderRadius: 10, paddingHorizontal: 10, paddingVertical: 2, marginLeft: 8,
  },
  countdownText: { color: "#fff", fontWeight: "700", fontSize: 14 },
  cameraHint: {
    position: "absolute", bottom: 60, alignSelf: "center",
    color: "rgba(255,255,255,0.55)", fontSize: 13, letterSpacing: 1,
  },
  facingBadge: {
    position: "absolute",
    top: 60,
    right: 20,
    backgroundColor: "rgba(0,0,0,0.45)",
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  facingBadgeText: {
    color: "#fff",
    fontSize: 11,
    fontWeight: "700",
    letterSpacing: 1,
  },

  // Corner brackets
  cornerTL: { position: "absolute", top: 120, left: 30,    width: 28, height: 28, borderTopWidth: 3,    borderLeftWidth: 3,   borderColor: "#fff" },
  cornerTR: { position: "absolute", top: 120, right: 30,   width: 28, height: 28, borderTopWidth: 3,    borderRightWidth: 3,  borderColor: "#fff" },
  cornerBL: { position: "absolute", bottom: 120, left: 30,  width: 28, height: 28, borderBottomWidth: 3, borderLeftWidth: 3,   borderColor: "#fff" },
  cornerBR: { position: "absolute", bottom: 120, right: 30, width: 28, height: 28, borderBottomWidth: 3, borderRightWidth: 3,  borderColor: "#fff" },

  // Shared modal base
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.5)",
    justifyContent: "flex-end",
  },
  modalContent: {
    backgroundColor: "#fff",
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 24,
    paddingBottom: 32,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: "700",
    color: "#1a1a1a",
    marginBottom: 18,
  },
  modalInput: {
    borderWidth: 1,
    borderColor: "#e5e7eb",
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    color: "#1a1a1a",
    marginBottom: 20,
    backgroundColor: "#f9fafb",
  },
  modalButtonRow: { flexDirection: "row", gap: 12 },
  modalBtn: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  modalBtnCancel: { backgroundColor: "#f3f4f6", borderWidth: 1, borderColor: "#e5e7eb" },
  modalBtnSave:   { backgroundColor: "#1a1a1a" },
  modalBtnTextCancel: { fontSize: 13, fontWeight: "700", color: "#1a1a1a" },
  modalBtnTextSave:   { fontSize: 13, fontWeight: "700", color: "#fff" },
});

// ─── CAMERA SETTINGS SCREEN STYLES  (cs.*) ───────────────────────────────────
// Isolated StyleSheet for the live camera settings HUD overlay.
const cs = StyleSheet.create({

  // Top bar
  topBar: {
    position:        "absolute",
    top:             0,
    left:            0,
    right:           0,
    height:          86,
    flexDirection:   "row",
    alignItems:      "flex-end",
    justifyContent:  "space-between",
    paddingHorizontal: 16,
    paddingBottom:   12,
    backgroundColor: "rgba(0,0,0,0.5)",
  },
  topIconBtn: {
    width:           40,
    height:          40,
    borderRadius:    20,
    backgroundColor: "rgba(255,255,255,0.2)",
    justifyContent:  "center",
    alignItems:      "center",
  },
  topIconText: {
    color:      "#fff",
    fontSize:   17,
    fontWeight: "700",
  },
  topTitle: {
    color:         "#fff",
    fontSize:      11,
    fontWeight:    "800",
    letterSpacing: 3,
    marginBottom:  8,
  },

  // Right-rail toggle buttons
  rightRail: {
    position:   "absolute",
    right:      12,
    top:        "22%",
    alignItems: "center",
    gap:        10,
  },
  railBtn: {
    width:           58,
    paddingVertical: 9,
    borderRadius:    14,
    backgroundColor: "rgba(0,0,0,0.5)",
    alignItems:      "center",
    borderWidth:     1.5,
    borderColor:     "rgba(255,255,255,0.15)",
  },
  railBtnOn: {
    backgroundColor: "rgba(250,204,21,0.18)",
    borderColor:     "#facc15",
  },
  railIcon: {
    fontSize:   20,
    color:      "#fff",
    lineHeight: 24,
  },
  railLabel: {
    fontSize:   10,
    fontWeight: "700",
    color:      "rgba(255,255,255,0.7)",
    marginTop:  2,
  },
  railLabelOn: {
    color: "#facc15",
  },

  // Bottom HUD panel
  bottomHud: {
    position:        "absolute",
    left:            0,
    right:           0,
    bottom:          0,
    backgroundColor: "rgba(0,0,0,0.6)",
    paddingBottom:   36,
    paddingTop:      6,
    borderTopWidth:  1,
    borderTopColor:  "rgba(255,255,255,0.08)",
  },

  // Expandable option tray
  tray: {
    paddingHorizontal: 16,
    paddingVertical:   12,
    borderBottomWidth: 1,
    borderBottomColor: "rgba(255,255,255,0.08)",
    marginBottom:      4,
  },
  trayTitle: {
    fontSize:      9,
    fontWeight:    "800",
    color:         "rgba(255,255,255,0.45)",
    letterSpacing: 3,
    marginBottom:  10,
  },
  trayRow: {
    flexDirection: "row",
    flexWrap:      "wrap",
    gap:           8,
  },
  trayPill: {
    paddingHorizontal: 16,
    paddingVertical:   8,
    borderRadius:      20,
    backgroundColor:   "rgba(255,255,255,0.1)",
    borderWidth:       1,
    borderColor:       "rgba(255,255,255,0.18)",
    alignItems:        "center",
  },
  trayPillWide: {
    minWidth: 60,
  },
  trayPillActive: {
    backgroundColor: "#facc15",
    borderColor:     "#facc15",
  },
  trayPillText: {
    fontSize:   13,
    fontWeight: "700",
    color:      "rgba(255,255,255,0.9)",
  },
  trayPillTextActive: {
    color: "#000",
  },
  trayPillSub: {
    fontSize:   9,
    fontWeight: "600",
    color:      "rgba(255,255,255,0.45)",
    marginTop:  2,
    letterSpacing: 0.5,
  },

  // Bottom icon row
  bottomRow: {
    flexDirection:     "row",
    justifyContent:    "space-around",
    alignItems:        "center",
    paddingHorizontal: 8,
    paddingTop:        10,
  },
  hudBtn: {
    alignItems:        "center",
    paddingVertical:   8,
    paddingHorizontal: 14,
    borderRadius:      14,
    minWidth:          58,
  },
  hudBtnActive: {
    backgroundColor: "rgba(250,204,21,0.15)",
  },
  hudBtnIcon: {
    fontSize:   22,
    color:      "rgba(255,255,255,0.7)",
    lineHeight: 26,
  },
  hudBtnIconActive: {
    color: "#facc15",
  },
  hudBtnLabel: {
    fontSize:      11,
    fontWeight:    "700",
    color:         "rgba(255,255,255,0.55)",
    textAlign:     "center",
    marginTop:     3,
    letterSpacing: 0.3,
  },
  hudBtnLabelActive: {
    color: "#facc15",
  },

  // Done button
  doneBtn: {
    backgroundColor:  "#fff",
    paddingHorizontal: 22,
    paddingVertical:  11,
    borderRadius:     22,
    shadowColor:      "#000",
    shadowOffset:     { width: 0, height: 2 },
    shadowOpacity:    0.25,
    shadowRadius:     4,
    elevation:        3,
  },
  doneBtnText: {
    fontSize:      14,
    fontWeight:    "800",
    color:         "#1a1a1a",
    letterSpacing: 0.5,
  },
});