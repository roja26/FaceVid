# FaceServer Application

## Overview
FaceServer is a web application designed for facial recognition and video processing. It consists of a backend server and a React Native-based frontend application. The backend is built using Python and utilizes various libraries for handling HTTP requests, websockets, and other functionalities. The frontend is built using React Native and Expo.

## Project Structure
```
FaceServer/
├── backend/
│   ├── server.py
│   ├── uploads/
├── face/
│   ├── pyvenv.cfg
│   ├── bin/
│   ├── include/
│   ├── lib/
│   │   ├── python3.14/
│   │   │   ├── site-packages/
│   │   │   │   ├── aiohttp/
│   │   │   │   ├── websockets/
│   │   │   │   └── ...
├── frontend/
│   ├── App-dark.js
│   ├── App.js
│   ├── app.json
│   ├── index.js
│   ├── package.json
│   ├── assets/
```

## Prerequisites
- Python 3.14
- Node.js and npm
- Expo CLI
- React Native

## Setup Instructions

### Backend Setup
1. Navigate to the `face` directory:
   ```bash
   cd /Users/rojasahoo/Documents/CVIT/cam_app/FaceServer/face
   ```
2. Activate the virtual environment:
   ```bash
   source bin/activate
   ```
3. Install the required Python packages:
   ```bash
   pip install -r ../requirements.txt
   ```
4. Start the backend server:
   ```bash
   python ../backend/server.py
   ```

### Frontend Setup
1. Navigate to the `frontend` directory:
   ```bash
   cd /Users/rojasahoo/Documents/CVIT/cam_app/FaceServer/frontend
   ```
2. Install the required dependencies:
   ```bash
   npm install
   ```

3. Update `SERVER_IP` in App.js based on what backend server gives it as.

4. Start the Expo development server:
   ```bash
   npx expo start -c
   ```

   or (for special wifi use when doing ngrok)

   ```bash
   npx expo start -c --tunnel
   ```
5. Use the Expo QR code to open the app on your mobile device.

## Usage
1. Ensure the backend server is running.
2. Use ngrok to expose the backend server to the internet:
   ```bash
   ngrok http 8765
   ```
3. Update the `BASE_URL` in the frontend code with the ngrok URL.
4. Start the frontend application using Expo.

## Summary of Commands for Startup
1. In backend run 
    ```bash
    python server.py
    ```

2. If using wifi (college or university)
    ```bash
    ngrok http 8765
    ```

3. If using wifi (college or university)
    ```bash
    npx expo start -c -tunnel 
    ```
else
```bash
    npx expo start -c 
```

## Notes
- If you change the device name, reload the frontend.
- If using college Wi-Fi, ensure to use ngrok for tunneling.
- No audio is recorded.
- Video length can be set to +1000ms.
- Can change location of where videos/photos are to be saved in server.py, `UPLOAD_DIR` or modify to upload to a server.

## Dependencies
### Backend
- aiohappyeyeballs==2.6.1
- aiohttp==3.13.4
- aiosignal==1.4.0
- attrs==26.1.0
- frozenlist==1.8.0
- idna==3.11
- multidict==6.7.1
- pip==26.0.1
- propcache==0.4.1
- websockets==16.0
- yarl==1.23.0

### Frontend
- @expo/ngrok: ^4.1.3
- @react-native-async-storage/async-storage: ^2.2.0
- expo: ~54.0.33
- expo-camera: ~17.0.10
- expo-device: ~8.0.10
- expo-file-system: ~19.0.21
- expo-module-scripts: ^55.0.2
- expo-status-bar: ~3.0.9
- react: 19.1.0
- react-native: 0.81.5