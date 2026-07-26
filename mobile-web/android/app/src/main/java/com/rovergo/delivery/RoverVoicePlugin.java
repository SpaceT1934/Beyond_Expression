package com.rovergo.delivery;

import android.Manifest;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

@CapacitorPlugin(
    name = "RoverVoice",
    permissions = {
        @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "microphone")
    }
)
public class RoverVoicePlugin extends Plugin {
    private static final String ASR_URL = "http://211.159.160.11:8800/api/asr";
    private static final int SAMPLE_RATE = 16000;
    private static final int MAX_RECORD_SECONDS = 15;

    private AudioRecord audioRecord;
    private Thread recordingThread;
    private volatile boolean recording = false;
    private volatile boolean discardRecording = false;

    @PluginMethod
    public void startListening(PluginCall call) {
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "microphonePermissionCallback");
            return;
        }
        beginAudioRecording(call);
    }

    @PermissionCallback
    private void microphonePermissionCallback(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) {
            beginAudioRecording(call);
        } else {
            call.reject("没有麦克风权限，请在系统设置中允许录音");
        }
    }

    @PluginMethod
    public void stopListening(PluginCall call) {
        stopListeningNative(false);
        call.resolve();
    }

    @PluginMethod
    public void cancelListening(PluginCall call) {
        stopListeningNative(true);
        call.resolve();
    }

    private void beginAudioRecording(PluginCall call) {
        if (recording) {
            call.reject("录音已经开始");
            return;
        }
        int minimum = AudioRecord.getMinBufferSize(
            SAMPLE_RATE,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        );
        if (minimum <= 0) {
            call.reject("手机录音服务暂时不可用");
            return;
        }
        int bufferSize = Math.max(minimum, 4096);
        try {
            AudioRecord recorder = new AudioRecord(
                MediaRecorder.AudioSource.VOICE_RECOGNITION,
                SAMPLE_RATE,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                bufferSize
            );
            if (recorder.getState() != AudioRecord.STATE_INITIALIZED) {
                recorder.release();
                call.reject("手机录音服务初始化失败");
                return;
            }
            audioRecord = recorder;
            discardRecording = false;
            recording = true;
            recorder.startRecording();
            notifyState("listening");
            recordingThread = new Thread(
                () -> captureAudio(recorder, bufferSize),
                "rover-go-audio-recorder"
            );
            recordingThread.start();
            call.resolve();
        } catch (Exception error) {
            recording = false;
            call.reject("无法启动麦克风，请检查录音权限", error);
        }
    }

    private void captureAudio(AudioRecord recorder, int bufferSize) {
        ByteArrayOutputStream pcm = new ByteArrayOutputStream();
        byte[] buffer = new byte[bufferSize];
        int maximumBytes = SAMPLE_RATE * 2 * MAX_RECORD_SECONDS;
        try {
            while (recording && pcm.size() < maximumBytes) {
                int remaining = maximumBytes - pcm.size();
                int read = recorder.read(buffer, 0, Math.min(buffer.length, remaining));
                if (read > 0) pcm.write(buffer, 0, read);
                else if (read < 0 && recording) throw new IllegalStateException("AudioRecord failed");
                else if (read < 0) break;
            }
        } catch (Exception ignored) {
            if (recording) discardRecording = true;
        } finally {
            recording = false;
            try {
                if (recorder.getRecordingState() == AudioRecord.RECORDSTATE_RECORDING) recorder.stop();
            } catch (Exception ignored) {
            }
            recorder.release();
            if (audioRecord == recorder) audioRecord = null;
            recordingThread = null;
        }

        byte[] audio = pcm.toByteArray();
        if (discardRecording) {
            notifyState("idle");
        } else if (audio.length < 6400) {
            notifyError("录音太短，请说完后再点停止");
        } else {
            notifyState("recognizing");
            requestRecognition(audio);
        }
    }

    private void stopListeningNative(boolean discard) {
        if (!recording) {
            if (discard) notifyState("idle");
            return;
        }
        discardRecording = discard;
        recording = false;
        AudioRecord recorder = audioRecord;
        if (recorder != null) {
            try {
                if (recorder.getRecordingState() == AudioRecord.RECORDSTATE_RECORDING) recorder.stop();
            } catch (Exception ignored) {
            }
        }
        if (!discard) notifyState("recognizing");
    }

    private void requestRecognition(byte[] pcm) {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(ASR_URL).openConnection();
            connection.setRequestMethod("POST");
            connection.setConnectTimeout(8000);
            connection.setReadTimeout(30000);
            connection.setDoOutput(true);
            connection.setRequestProperty("Content-Type", "audio/pcm");
            connection.setFixedLengthStreamingMode(pcm.length);
            try (OutputStream output = connection.getOutputStream()) {
                output.write(pcm);
            }

            int responseCode = connection.getResponseCode();
            InputStream responseStream = responseCode >= 200 && responseCode < 300
                ? connection.getInputStream()
                : connection.getErrorStream();
            if (responseStream == null) throw new IllegalStateException("Empty ASR response");
            ByteArrayOutputStream responseBytes = new ByteArrayOutputStream();
            try (InputStream input = responseStream) {
                byte[] buffer = new byte[4096];
                int read;
                while ((read = input.read(buffer)) != -1) responseBytes.write(buffer, 0, read);
            }
            JSONObject response = new JSONObject(responseBytes.toString(StandardCharsets.UTF_8.name()));
            String recognized = response.optString("text", "").trim();
            if (responseCode < 200 || responseCode >= 300 || recognized.isEmpty()) {
                throw new IllegalStateException("ASR request failed");
            }
            JSObject result = new JSObject();
            result.put("text", recognized);
            notifyListeners("recognized", result);
        } catch (Exception ignored) {
            notifyError("豆包语音识别暂时没有响应，请检查网络后重试");
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private void notifyState(String state) {
        JSObject data = new JSObject();
        data.put("state", state);
        notifyListeners("stateChange", data);
    }

    private void notifyError(String message) {
        JSObject data = new JSObject();
        data.put("message", message);
        notifyListeners("recognitionError", data);
    }

    @Override
    protected void handleOnDestroy() {
        stopListeningNative(true);
        super.handleOnDestroy();
    }
}
