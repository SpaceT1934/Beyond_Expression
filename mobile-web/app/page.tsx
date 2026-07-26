"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  Capacitor,
  registerPlugin,
  type PluginListenerHandle,
} from "@capacitor/core";
import { BleClient } from "@capacitor-community/bluetooth-le";
import { SpeechRecognition as NativeSpeechRecognition } from "@capgo/capacitor-speech-recognition";
import { RingAudioReceiver } from "@/lib/ring-protocol";

type Product = {
  id: string;
  name: string;
  detail: string;
  price: number;
  color: string;
  glyph: string;
  image?: string;
  category: "饮品" | "零食" | "日用";
  inStock: boolean;
};

type AudioContextWindow = Window & {
  webkitAudioContext?: typeof AudioContext;
};

type RoverVoicePlugin = {
  startListening: () => Promise<void>;
  stopListening: () => Promise<void>;
  cancelListening: () => Promise<void>;
  addListener: (
    eventName: "stateChange" | "recognized" | "recognitionError",
    listener: (event: { state?: string; text?: string; message?: string }) => void,
  ) => Promise<PluginListenerHandle>;
};

const RoverVoice = registerPlugin<RoverVoicePlugin>("RoverVoice");

type RemoteOrder = {
  id: string;
  status: string;
  statusMessage: string;
};

const ICONS = {
  ArrowLeft: "←",
  ArrowRight: "→",
  Check: "✓",
  ChevronDown: "⌄",
  Clock3: "◷",
  Bluetooth: "⌁",
  Home: "⌂",
  MapPin: "⌖",
  Mic: "●",
  Minus: "−",
  PackageCheck: "▣",
  Plus: "+",
  Search: "⌕",
  ShoppingBag: "▱",
  Sparkles: "✦",
  UserRound: "○",
  Volume2: "≋",
  X: "×",
} as const;

function Icon({ name }: { name: keyof typeof ICONS }) {
  return (
    <span className={`icon icon-${name}`} aria-hidden="true">
      {ICONS[name]}
    </span>
  );
}

const PRODUCTS: Product[] = [
  {
    id: "bread",
    name: "软香面包",
    detail: "独立包装 · 当日补货",
    price: 6,
    color: "#F4D7AE",
    glyph: "包",
    image: "/products/bread.webp",
    category: "零食",
    inStock: true,
  },
  {
    id: "drink",
    name: "瓶装饮料",
    detail: "500ml · 冰镇配送",
    price: 5,
    color: "#DCEBFF",
    glyph: "饮",
    image: "/products/drink.webp",
    category: "饮品",
    inStock: true,
  },
  {
    id: "gum",
    name: "清新口香糖",
    detail: "薄荷味 · 12片装",
    price: 7,
    color: "#DDEBC9",
    glyph: "糖",
    image: "/products/gum.webp",
    category: "零食",
    inStock: true,
  },
  {
    id: "chips",
    name: "海盐薯片",
    detail: "原切薄脆 · 60g",
    price: 8,
    color: "#FFE4AC",
    glyph: "脆",
    image: "/products/chips.webp",
    category: "零食",
    inStock: false,
  },
  {
    id: "bar",
    name: "坚果能量棒",
    detail: "混合坚果 · 40g",
    price: 10,
    color: "#F0D7C5",
    glyph: "能",
    image: "/products/bar.webp",
    category: "零食",
    inStock: false,
  },
  {
    id: "tissue",
    name: "便携纸巾",
    detail: "原生木浆 · 10包",
    price: 7,
    color: "#E3E7F3",
    glyph: "纸",
    image: "/products/tissue.webp",
    category: "日用",
    inStock: false,
  },
];

const QUICK_PROMPTS = [
  "帮我送一瓶饮料到 A3",
  "来一个面包，送到会议室",
  "一盒口香糖，送到前台",
];

const ASSET_BASE = process.env.NEXT_PUBLIC_BASE_PATH || "";
const CLOUD_API_BASE =
  process.env.NEXT_PUBLIC_ORDER_API_URL ||
  "https://last-cables-third-tiles.trycloudflare.com/rover-go-api";
const RING_NUS_SERVICE = "6e400001-b5a3-f393-e0a9-e50e24dcca9e";
const RING_NUS_TX = "6e400003-b5a3-f393-e0a9-e50e24dcca9e";

function getApiBase() {
  if (typeof window !== "undefined" && window.location.hostname === "211.159.160.11") {
    return "/rover-go-api";
  }
  return CLOUD_API_BASE;
}

function getAsrUrl() {
  if (
    typeof window !== "undefined" &&
    window.location.hostname === "211.159.160.11" &&
    window.location.port === "9090"
  ) {
    return "/rover-go-asr/api/asr";
  }
  return "https://211.159.160.11:9090/rover-go-asr/api/asr";
}

function encodePcm16(chunks: Float32Array[], inputSampleRate: number) {
  const inputLength = chunks.reduce((total, chunk) => total + chunk.length, 0);
  const input = new Float32Array(inputLength);
  let inputOffset = 0;
  chunks.forEach((chunk) => {
    input.set(chunk, inputOffset);
    inputOffset += chunk.length;
  });

  const outputLength = Math.max(1, Math.floor((inputLength * 16000) / inputSampleRate));
  const pcm = new ArrayBuffer(outputLength * 2);
  const view = new DataView(pcm);
  const sampleRatio = inputSampleRate / 16000;

  for (let index = 0; index < outputLength; index += 1) {
    const sourcePosition = index * sampleRatio;
    const leftIndex = Math.floor(sourcePosition);
    const rightIndex = Math.min(inputLength - 1, leftIndex + 1);
    const mix = sourcePosition - leftIndex;
    const sample = Math.max(
      -1,
      Math.min(1, input[leftIndex] * (1 - mix) + input[rightIndex] * mix),
    );
    view.setInt16(index * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  return pcm;
}

export default function HomePage() {
  const [tab, setTab] = useState<"ai" | "shop" | "orders">("ai");
  const [prompt, setPrompt] = useState("");
  const [listening, setListening] = useState(false);
  const [voiceStopping, setVoiceStopping] = useState(false);
  const [cart, setCart] = useState<Record<string, number>>({});
  const [sheetOpen, setSheetOpen] = useState(false);
  const [orderComplete, setOrderComplete] = useState(false);
  const [remoteOrder, setRemoteOrder] = useState<RemoteOrder | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [ringPanelOpen, setRingPanelOpen] = useState(false);
  const [ringConnected, setRingConnected] = useState(false);
  const [ringBusy, setRingBusy] = useState(false);
  const [ringDeviceId, setRingDeviceId] = useState("");
  const [ringMessage, setRingMessage] = useState("尚未连接戒指");
  const [ringRecordingState, setRingRecordingState] =
    useState<"idle" | "waiting" | "receiving" | "received" | "error">("idle");
  const [ringRecordingBytes, setRingRecordingBytes] = useState(0);
  const [ringRecordingIndex, setRingRecordingIndex] = useState<number | null>(null);
  const [ringRecordingUrl, setRingRecordingUrl] = useState("");
  const ringRecordingArmedRef = useRef(false);
  const ringRecordingUrlRef = useRef("");
  const ringAudioReceiverRef = useRef<RingAudioReceiver | null>(null);
  const nativeVoiceActiveRef = useRef(false);
  const nativeVoiceTranscriptRef = useRef("");
  const nativeVoiceStartGuardRef = useRef(false);
  const webVoiceStartingRef = useRef(false);
  const webVoiceStreamRef = useRef<MediaStream | null>(null);
  const webVoiceContextRef = useRef<AudioContext | null>(null);
  const webVoiceSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const webVoiceProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const webVoiceGainRef = useRef<GainNode | null>(null);
  const webVoiceChunksRef = useRef<Float32Array[]>([]);
  const webVoiceSampleRateRef = useRef(48000);
  const [aiMessage, setAiMessage] = useState("想要什么，随意告诉我");
  const [category, setCategory] = useState<"全部" | Product["category"]>("全部");

  const cartItems = useMemo(
    () =>
      PRODUCTS.filter((item) => cart[item.id]).map((item) => ({
        ...item,
        count: cart[item.id],
      })),
    [cart],
  );

  const cartCount = cartItems.reduce((sum, item) => sum + item.count, 0);
  const subtotal = cartItems.reduce((sum, item) => sum + item.price * item.count, 0);

  useEffect(() => {
    if (!remoteOrder?.id) return;

    const refreshStatus = async () => {
      try {
        const response = await fetch(`${getApiBase()}/orders/${remoteOrder.id}`, {
          cache: "no-store",
        });
        if (!response.ok) return;
        const nextOrder = (await response.json()) as RemoteOrder;
        setRemoteOrder(nextOrder);
      } catch {
        // Keep the last known status and retry on the next interval.
      }
    };

    const timer = window.setInterval(refreshStatus, 3000);
    refreshStatus();
    return () => window.clearInterval(timer);
  }, [remoteOrder?.id]);

  useEffect(
    () => () => {
      if (ringRecordingUrlRef.current) URL.revokeObjectURL(ringRecordingUrlRef.current);
      webVoiceProcessorRef.current?.disconnect();
      webVoiceSourceRef.current?.disconnect();
      webVoiceGainRef.current?.disconnect();
      webVoiceStreamRef.current?.getTracks().forEach((track) => track.stop());
      void webVoiceContextRef.current?.close();
      webVoiceStreamRef.current = null;
      webVoiceContextRef.current = null;
    },
    [],
  );

  const updateCart = (id: string, delta: number) => {
    if (!PRODUCTS.find((item) => item.id === id)?.inStock) return;
    setCart((current) => {
      const next = Math.max(0, (current[id] || 0) + delta);
      return { ...current, [id]: next };
    });
  };

  const connectRing = async () => {
    if (ringBusy) return;
    setRingBusy(true);
    setRingMessage("正在初始化蓝牙…");
    try {
      if (!Capacitor.isNativePlatform()) {
        setRingMessage("请在“表达无界”手机 App 中连接戒指");
        return;
      }

      await BleClient.initialize({ androidNeverForLocation: true });
      setRingMessage("正在搜索附近的戒指…");
      const device = await BleClient.requestDevice({
        services: [RING_NUS_SERVICE],
        optionalServices: [RING_NUS_SERVICE],
      });

      await BleClient.connect(device.deviceId, () => {
        setRingConnected(false);
        setRingMessage("戒指连接已断开");
      });

      const services = await BleClient.getServices(device.deviceId);
      const hasNus = services.some(
        (service) => service.uuid.toLowerCase() === RING_NUS_SERVICE,
      );
      if (!hasNus) {
        await BleClient.disconnect(device.deviceId);
        throw new Error("所选设备不是支持 NUS 协议的戒指");
      }

      ringAudioReceiverRef.current = new RingAudioReceiver({
        onProgress: ({ fileIndex, receivedBytes }) => {
          setRingRecordingIndex(fileIndex);
          setRingRecordingBytes(receivedBytes);
          setRingRecordingState("receiving");
        },
        onComplete: ({ fileIndex, bytes }) => {
          if (ringRecordingUrlRef.current) {
            URL.revokeObjectURL(ringRecordingUrlRef.current);
          }
          const url = URL.createObjectURL(
            new Blob([bytes.buffer as ArrayBuffer], { type: "application/octet-stream" }),
          );
          ringRecordingUrlRef.current = url;
          ringRecordingArmedRef.current = false;
          setRingRecordingUrl(url);
          setRingRecordingIndex(fileIndex);
          setRingRecordingBytes(bytes.byteLength);
          setRingRecordingState("received");
        },
        onError: (message) => {
          ringRecordingArmedRef.current = false;
          setRingRecordingState("error");
          setRingMessage(`录音接收失败：${message}`);
        },
      });
      await BleClient.startNotifications(
        device.deviceId,
        RING_NUS_SERVICE,
        RING_NUS_TX,
        (value) => {
          if (!ringRecordingArmedRef.current) return;
          ringAudioReceiverRef.current?.feed(
            new Uint8Array(value.buffer, value.byteOffset, value.byteLength),
          );
        },
      );

      setRingDeviceId(device.deviceId);
      setRingConnected(true);
      setRingMessage(`已连接 ${device.name || "Zilo Ring"}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "连接失败";
      setRingConnected(false);
      setRingMessage(message.includes("cancel") ? "已取消选择" : `连接失败：${message}`);
    } finally {
      setRingBusy(false);
    }
  };

  const disconnectRing = async () => {
    if (!ringDeviceId || ringBusy) return;
    setRingBusy(true);
    try {
      await BleClient.stopNotifications(ringDeviceId, RING_NUS_SERVICE, RING_NUS_TX);
      await BleClient.disconnect(ringDeviceId);
    } catch {
      // The ring may already be disconnected.
    } finally {
      setRingConnected(false);
      setRingDeviceId("");
      setRingMessage("戒指已断开");
      ringRecordingArmedRef.current = false;
      ringAudioReceiverRef.current?.reset();
      setRingRecordingState("idle");
      setRingBusy(false);
    }
  };

  const waitForRingRecording = () => {
    if (!ringConnected || !ringAudioReceiverRef.current) return;
    ringAudioReceiverRef.current.reset();
    ringRecordingArmedRef.current = true;
    setRingRecordingBytes(0);
    setRingRecordingIndex(null);
    setRingRecordingState("waiting");
    setRingMessage("正在等待录音：长按戒指说话，松开后自动接收");
  };

  const cancelRingRecording = () => {
    ringRecordingArmedRef.current = false;
    ringAudioReceiverRef.current?.reset();
    setRingRecordingState("idle");
    setRingMessage("已取消等待录音");
  };

  const interpretPrompt = (value: string) => {
    const text = value.trim();
    if (!text) return;
    const picks: Record<string, number> = {};
    if (/面包|早餐|饿/.test(text)) picks.bread = /两|2/.test(text) ? 2 : 1;
    if (/饮料|水|矿泉水|冰水|汽水|可乐|咖啡|茶/.test(text)) {
      picks.drink = /两|2/.test(text) ? 2 : 1;
    }
    if (/口香糖|香口胶/.test(text)) picks.gum = /两|2/.test(text) ? 2 : 1;
    if (Object.keys(picks).length === 0) {
      setAiMessage("目前仅有面包、饮料和口香糖，其他商品暂时缺货");
      return;
    }
    setCart(picks);
    setAiMessage("明白，已经帮你整理好了");
    setSheetOpen(true);
  };

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;

    const stateHandle = RoverVoice.addListener("stateChange", ({ state }) => {
      if (state === "listening") {
        setListening(true);
        setVoiceStopping(false);
        setAiMessage("正在录音，说完后再点一次麦克风");
      } else if (state === "recognizing") {
        setListening(true);
        setVoiceStopping(true);
        setAiMessage("正在用豆包识别语音…");
      } else {
        setListening(false);
        setVoiceStopping(false);
      }
    });
    const recognizedHandle = RoverVoice.addListener("recognized", ({ text }) => {
      const transcript = String(text || "").trim();
      setListening(false);
      setVoiceStopping(false);
      if (!transcript) {
        setAiMessage("没有听清，请再说一次");
        return;
      }
      setPrompt(transcript);
      interpretPrompt(transcript);
    });
    const errorHandle = RoverVoice.addListener("recognitionError", ({ message }) => {
      setListening(false);
      setVoiceStopping(false);
      setAiMessage(`语音识别失败：${message || "豆包识别服务异常"}`);
    });

    return () => {
      void stateHandle.then((handle) => handle.remove());
      void recognizedHandle.then((handle) => handle.remove());
      void errorHandle.then((handle) => handle.remove());
    };
  }, []);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    // Android uses the DeskBot-style RoverVoice PCM recorder instead.
    return;

    const partialHandle = NativeSpeechRecognition.addListener(
      "partialResults",
      (event) => {
        if (!nativeVoiceActiveRef.current) return;
        const transcript =
          event?.accumulatedText?.trim() ||
          event?.matches?.[0]?.trim() ||
          event?.accumulated?.trim() ||
          "";
        if (!transcript) return;
        nativeVoiceTranscriptRef.current = transcript;
        setPrompt(transcript);
      },
    );

    const stateHandle = NativeSpeechRecognition.addListener(
      "listeningState",
      (event) => {
        if (event?.state !== "stopped" && event?.status !== "stopped") return;
        if (!nativeVoiceActiveRef.current) return;
        nativeVoiceActiveRef.current = false;
        nativeVoiceStartGuardRef.current = false;
        setListening(false);
        setVoiceStopping(false);
        const transcript = nativeVoiceTranscriptRef.current.trim();
        if (transcript) {
          interpretPrompt(transcript);
        } else {
          setAiMessage("没有识别到文字，请靠近手机再说一次");
        }
      },
    );

    const errorHandle = NativeSpeechRecognition.addListener("error", (event) => {
      if (!nativeVoiceActiveRef.current) return;
      nativeVoiceActiveRef.current = false;
      nativeVoiceStartGuardRef.current = false;
      setListening(false);
      setVoiceStopping(false);
      if (event?.code === "NO_MATCH" || event?.code === "SPEECH_TIMEOUT") {
        setAiMessage("没有听清，请靠近手机再说一次");
      } else {
        setAiMessage(`语音识别失败：${event?.message || "系统语音服务返回异常"}`);
      }
    });

    return () => {
      void partialHandle.then((handle) => handle.remove());
      void stateHandle.then((handle) => handle.remove());
      void errorHandle.then((handle) => handle.remove());
    };
  }, []);

  const startWebVoice = async () => {
    if (webVoiceStartingRef.current || webVoiceStreamRef.current) return;
    if (!window.isSecureContext) {
      setAiMessage("浏览器只允许 HTTPS 页面使用麦克风");
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setAiMessage("当前浏览器不支持麦克风录音，请换用最新版浏览器");
      return;
    }
    webVoiceStartingRef.current = true;
    setAiMessage("正在打开麦克风…");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      const AudioContextConstructor =
        window.AudioContext || (window as AudioContextWindow).webkitAudioContext;
      if (!AudioContextConstructor) {
        stream.getTracks().forEach((track) => track.stop());
        throw new Error("浏览器不支持音频采集");
      }

      const context = new AudioContextConstructor();
      await context.resume();
      const source = context.createMediaStreamSource(stream);
      const processor = context.createScriptProcessor(4096, 1, 1);
      const silentGain = context.createGain();
      silentGain.gain.value = 0;
      webVoiceChunksRef.current = [];
      processor.onaudioprocess = (event) => {
        webVoiceChunksRef.current.push(
          new Float32Array(event.inputBuffer.getChannelData(0)),
        );
      };
      source.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(context.destination);

      webVoiceStreamRef.current = stream;
      webVoiceContextRef.current = context;
      webVoiceSourceRef.current = source;
      webVoiceProcessorRef.current = processor;
      webVoiceGainRef.current = silentGain;
      webVoiceSampleRateRef.current = context.sampleRate;
      setListening(true);
      setVoiceStopping(false);
      setAiMessage("我在听，请说出商品和送达位置");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/permission|denied|notallowed/i.test(message)) {
        setAiMessage("麦克风权限被拒绝，请在浏览器设置中允许麦克风");
      } else {
        setAiMessage(`无法启动麦克风：${message}`);
      }
      setListening(false);
      setVoiceStopping(false);
    } finally {
      webVoiceStartingRef.current = false;
    }
  };

  const stopWebVoice = async () => {
    const stream = webVoiceStreamRef.current;
    const context = webVoiceContextRef.current;
    if (!stream || !context) {
      setListening(false);
      setVoiceStopping(false);
      return;
    }
    setVoiceStopping(true);
    setAiMessage("正在发送给豆包识别…");

    webVoiceProcessorRef.current?.disconnect();
    webVoiceSourceRef.current?.disconnect();
    webVoiceGainRef.current?.disconnect();
    stream.getTracks().forEach((track) => track.stop());
    await context.close().catch(() => undefined);
    webVoiceStreamRef.current = null;
    webVoiceContextRef.current = null;
    webVoiceSourceRef.current = null;
    webVoiceProcessorRef.current = null;
    webVoiceGainRef.current = null;

    const chunks = webVoiceChunksRef.current;
    webVoiceChunksRef.current = [];
    if (!chunks.length) {
      setListening(false);
      setVoiceStopping(false);
      setAiMessage("没有录到声音，请重新录制");
      return;
    }

    const pcm = encodePcm16(chunks, webVoiceSampleRateRef.current);
    if (pcm.byteLength < 6400) {
      setListening(false);
      setVoiceStopping(false);
      setAiMessage("录音时间太短，请至少说一秒钟");
      return;
    }

    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 30000);
    try {
      const response = await fetch(getAsrUrl(), {
        method: "POST",
        headers: { "Content-Type": "audio/pcm" },
        body: pcm,
        cache: "no-store",
        signal: controller.signal,
      });
      const result = (await response.json().catch(() => ({}))) as {
        text?: string;
        error?: string;
      };
      if (!response.ok) {
        throw new Error(
          result.error === "speech_not_detected"
            ? "没有识别到清晰语音"
            : `识别服务返回 ${response.status}`,
        );
      }
      const transcript = String(result.text || "").trim();
      if (!transcript) throw new Error("没有识别到清晰语音");
      setPrompt(transcript);
      interpretPrompt(transcript);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setAiMessage(
        error instanceof DOMException && error.name === "AbortError"
          ? "识别请求超时，请检查手机网络"
          : `语音识别失败：${message}`,
      );
    } finally {
      window.clearTimeout(timeout);
      setListening(false);
      setVoiceStopping(false);
    }
  };

  const startVoice = async () => {
    if (Capacitor.isNativePlatform()) {
      try {
        if (listening) {
          setVoiceStopping(true);
          setAiMessage("正在识别刚才的语音…");
          await RoverVoice.stopListening();
        } else {
          setListening(true);
          setVoiceStopping(false);
          setAiMessage("正在打开麦克风…");
          await RoverVoice.startListening();
        }
      } catch (error) {
        setListening(false);
        setVoiceStopping(false);
        setAiMessage(
          `语音识别失败：${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return;
    }

    if (listening || webVoiceStreamRef.current) {
      await stopWebVoice();
      return;
    }
    await startWebVoice();
  };

  const submitOrder = async () => {
    if (!cartItems.length || submitting) return;
    setSubmitting(true);
    setSubmitError("");
    try {
      const response = await fetch(`${getApiBase()}/orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: cartItems.map((item) => ({ id: item.id, count: item.count })),
          destination: "西岸 AI 中心 · A3 共享工位",
          note: prompt,
          source: "rover-go-mobile-web",
        }),
      });
      if (!response.ok) {
        throw new Error(`订单服务返回 ${response.status}`);
      }
      const created = (await response.json()) as RemoteOrder;
      setRemoteOrder(created);
      setSheetOpen(false);
      setOrderComplete(true);
      setTab("orders");
    } catch {
      setSubmitError("订单发送失败，请检查网络后重试");
    } finally {
      setSubmitting(false);
    }
  };

  const resetDemo = () => {
    setOrderComplete(false);
    setRemoteOrder(null);
    setSubmitError("");
    setCart({});
    setPrompt("");
    setAiMessage("想要什么，随意告诉我");
    setTab("ai");
  };

  return (
    <main className="app-shell web-pixel-shell">
      <div className="phone">
        <div className="phone-content">
          <header className="topbar">
            <div>
              <p className="brand">
                表达<span>无界</span>
              </p>
              <small className="brand-tag">BEYOND EXPRESSION</small>
              <button className="location" aria-label="切换配送位置">
                <Icon name="MapPin" />
                西岸 AI 中心 · A3
                <Icon name="ChevronDown" />
              </button>
            </div>
            <button
              className={`avatar ${ringConnected ? "ring-online" : ""}`}
              aria-label="戒指蓝牙连接"
              onClick={() => setRingPanelOpen(true)}
            >
              <Icon name="Bluetooth" />
              <i />
            </button>
            <div className="pixel-system-bar" aria-hidden="true">
              <span>BEYOND_OS</span>
              <b>ONLINE</b>
              <span>EXPRESS_MODE</span>
            </div>
          </header>

          {tab === "ai" && (
          <section className="ai-page page">
            <div className="hero-copy">
              <div className="ai-kicker">
                <Icon name="Sparkles" />
                AI 随心下单
              </div>
              <h1>
                随意交互下单，
                <br />
                <em>剩下的交给我。</em>
              </h1>
              <p>语音、文字或直接选购都可以，机器人会完成取货与配送。</p>
            </div>

            <div className={`voice-stage ${listening ? "is-listening" : ""}`}>
              <div className="voice-mode">
                <i />
                {voiceStopping ? "DOUBAO ASR" : listening ? "LIVE LISTENING" : "VOICE ORDER"}
              </div>
              <div className="signal signal-one" />
              <div className="signal signal-two" />
              <button
                className="voice-button"
                onClick={startVoice}
                disabled={voiceStopping}
                aria-label={
                  voiceStopping ? "正在识别" : listening ? "停止聆听" : "开始语音下单"
                }
              >
                {listening && !voiceStopping ? <Icon name="Volume2" /> : <Icon name="Mic" />}
              </button>
              <div className="wave" aria-hidden="true">
                {[10, 18, 28, 15, 36, 24, 40, 19, 31, 14, 22].map((height, index) => (
                  <i key={index} style={{ height }} />
                ))}
              </div>
              <div className="voice-caption">
                <strong>
                  {voiceStopping ? "正在识别…" : listening ? "正在聆听，再点一次结束" : aiMessage}
                </strong>
                <span>
                  {voiceStopping
                    ? "豆包正在理解你的指令"
                    : listening
                      ? "说完后再次点击麦克风"
                      : "点一下，说出商品与送达位置"}
                </span>
              </div>
            </div>

            <div className="text-order">
              <Icon name="Search" />
              <input
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") interpretPrompt(prompt);
                }}
                placeholder="也可以直接输入：一杯咖啡送到会议室"
                aria-label="文字描述订单"
              />
              <button
                onClick={() => interpretPrompt(prompt)}
                disabled={!prompt.trim()}
                aria-label="解析订单"
              >
                <Icon name="ArrowRight" />
              </button>
            </div>

            <div className="quick-section">
              <div className="section-title">
                <span>试着这样说</span>
                <small>常用指令</small>
              </div>
              <div className="prompt-list">
                {QUICK_PROMPTS.map((item, index) => (
                  <button
                    key={item}
                    onClick={() => {
                      setPrompt(item);
                      interpretPrompt(item);
                    }}
                  >
                    <b>0{index + 1}</b>
                    <span>{item}</span>
                    <Icon name="ArrowRight" />
                  </button>
                ))}
              </div>
            </div>

            <button className="switch-mode" onClick={() => setTab("shop")}>
              <Icon name="ShoppingBag" />
              想自己选？进入传统下单
              <Icon name="ArrowRight" />
            </button>
          </section>
          )}

          {tab === "shop" && (
          <section className="shop-page page">
            <div className="page-heading">
              <button onClick={() => setTab("ai")} aria-label="返回 AI 下单">
                <Icon name="ArrowLeft" />
              </button>
              <div>
                <small>TRADITIONAL ORDER</small>
                <h2>选购商品</h2>
              </div>
              <button className="bag-button" onClick={() => cartCount && setSheetOpen(true)}>
                <Icon name="ShoppingBag" />
                {cartCount > 0 && <b>{cartCount}</b>}
              </button>
            </div>

            <div className="shop-search">
              <Icon name="Search" />
              <span>搜索商品</span>
            </div>

            <div className="category-tabs">
              {(["全部", "饮品", "零食", "日用"] as const).map((item) => (
                <button
                  className={category === item ? "active" : ""}
                  key={item}
                  onClick={() => setCategory(item)}
                >
                  {item}
                </button>
              ))}
            </div>

            <div className="product-grid">
              {PRODUCTS.filter(
                (item) => category === "全部" || item.category === category,
              ).map((product) => {
                const count = cart[product.id] || 0;
                return (
                  <article className={`product-card ${product.inStock ? "" : "is-out"}`} key={product.id}>
                    <div className="product-art" style={{ background: product.color }}>
                      {product.image ? (
                        <img
                          src={`${ASSET_BASE}${product.image}`}
                          alt={product.name}
                          width="240"
                          height="240"
                          loading="lazy"
                          decoding="async"
                        />
                      ) : (
                        <span>{product.glyph}</span>
                      )}
                      <small>{product.inStock ? product.category : "缺货"}</small>
                    </div>
                    <div className="product-info">
                      <h3>{product.name}</h3>
                      <p>{product.detail}</p>
                      <div>
                        <strong>{product.inStock ? `¥${product.price}` : "暂时缺货"}</strong>
                        {!product.inStock ? (
                          <button className="sold-out-button" disabled aria-label={`${product.name}缺货`}>
                            缺
                          </button>
                        ) : count === 0 ? (
                          <button onClick={() => updateCart(product.id, 1)} aria-label={`添加${product.name}`}>
                            <Icon name="Plus" />
                          </button>
                        ) : (
                          <div className="stepper">
                            <button onClick={() => updateCart(product.id, -1)}>
                              <Icon name="Minus" />
                            </button>
                            <b>{count}</b>
                            <button onClick={() => updateCart(product.id, 1)}>
                              <Icon name="Plus" />
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>

            {cartCount > 0 && (
              <button className="cart-bar" onClick={() => setSheetOpen(true)}>
                <span>
                  <Icon name="ShoppingBag" />
                  <b>{cartCount}</b>
                </span>
                <strong>确认订单 · ¥{subtotal}</strong>
                <Icon name="ArrowRight" />
              </button>
            )}
          </section>
          )}

          {tab === "orders" && (
          <section className="orders-page page">
            <div className="page-heading">
              <button onClick={() => setTab("ai")} aria-label="返回首页">
                <Icon name="ArrowLeft" />
              </button>
              <div>
                <small>MY DELIVERY</small>
                <h2>订单进度</h2>
              </div>
              <div className="status-dot" />
            </div>

            {orderComplete ? (
              <>
                <div className="order-hero">
                  <div className="success-mark">
                    <Icon name="Check" />
                  </div>
                  <span>{remoteOrder?.id || "正在创建订单"}</span>
                  <h2>
                    {remoteOrder?.status === "pending"
                      ? "等待 Mac 接收订单"
                      : remoteOrder?.status === "received"
                        ? "Mac 已收到订单"
                        : remoteOrder?.statusMessage || "订单已提交到云端"}
                  </h2>
                  <p>预计 8 分钟送达 · A3 共享工位</p>
                </div>

                <div className="route-card">
                  <div className="route-map">
                    <div className="route-line" />
                    <i className="station start">S</i>
                    <div className="dog-marker">R</div>
                    <i className="station end">A3</i>
                  </div>
                  <div className="route-meta">
                    <span>
                      <Icon name="Clock3" />
                      约 8 分钟
                    </span>
                    <span>
                      <Icon name="MapPin" />
                      420 米
                    </span>
                  </div>
                </div>

                <div className="timeline">
                  {[
                    ["订单已确认", "22:31", true],
                    ["前往取货站", "机器人即将出发", true],
                    ["机械臂装载", "等待中", false],
                    ["配送至 A3", "预计 22:39", false],
                  ].map(([label, meta, active], index) => (
                    <div className={active ? "active" : ""} key={label as string}>
                      <i>{active ? <Icon name="Check" /> : index + 1}</i>
                      <span>
                        <strong>{label}</strong>
                        <small>{meta}</small>
                      </span>
                    </div>
                  ))}
                </div>

                <button className="secondary-action" onClick={resetDemo}>
                  结束演示，创建新订单
                </button>
              </>
            ) : (
              <div className="empty-order">
                <Icon name="PackageCheck" />
                <h2>还没有进行中的订单</h2>
                <p>通过 AI 语音或传统选购创建第一笔配送任务。</p>
                <button onClick={() => setTab("ai")}>去下单</button>
              </div>
            )}
          </section>
          )}
        </div>

        <nav className="bottom-nav" aria-label="主导航">
          <button className={tab === "ai" ? "active" : ""} onClick={() => setTab("ai")}>
            <Icon name="Home" />
            <span>AI 下单</span>
          </button>
          <button className={tab === "shop" ? "active" : ""} onClick={() => setTab("shop")}>
            <Icon name="ShoppingBag" />
            <span>选购</span>
          </button>
          <button className={tab === "orders" ? "active" : ""} onClick={() => setTab("orders")}>
            <Icon name="PackageCheck" />
            <span>订单</span>
          </button>
        </nav>

        {sheetOpen && (
          <div className="sheet-layer" role="dialog" aria-modal="true" aria-label="确认订单">
            <button className="sheet-backdrop" onClick={() => setSheetOpen(false)} aria-label="关闭订单确认" />
            <div className="order-sheet">
              <div className="sheet-handle" />
              <div className="sheet-heading">
                <div>
                  <small>AI 已为你整理</small>
                  <h2>确认这份订单</h2>
                </div>
                <button onClick={() => setSheetOpen(false)} aria-label="关闭">
                  <Icon name="X" />
                </button>
              </div>

              <div className="ai-note">
                <Icon name="Sparkles" />
                <p>
                  已识别商品与送达点。预计 <strong>8 分钟</strong>送达。
                </p>
              </div>

              <div className="sheet-items">
                {cartItems.map((item) => (
                  <div key={item.id}>
                    <span className="mini-art" style={{ background: item.color }}>
                      {item.image ? (
                        <img src={`${ASSET_BASE}${item.image}`} alt="" />
                      ) : (
                        item.glyph
                      )}
                    </span>
                    <span>
                      <strong>{item.name}</strong>
                      <small>数量 × {item.count}</small>
                    </span>
                    <b>¥{item.price * item.count}</b>
                  </div>
                ))}
              </div>

              <div className="delivery-card">
                <Icon name="MapPin" />
                <span>
                  <small>送达位置</small>
                  <strong>西岸 AI 中心 · A3 共享工位</strong>
                </span>
                <button>修改</button>
              </div>

              <div className="price-row">
                <span>商品小计</span>
                <b>¥{subtotal}</b>
                <span>机器人配送</span>
                <b>免费</b>
                <strong>合计</strong>
                <em>¥{subtotal}</em>
              </div>

              <button className="primary-action" onClick={submitOrder} disabled={submitting}>
                {submitting ? "正在发送…" : "确认并发送订单"}
                <span>¥{subtotal}</span>
                <Icon name="ArrowRight" />
              </button>
              {submitError && <p className="submit-error">{submitError}</p>}
              <p className="demo-notice">订单会发送到腾讯云并由 Mac 接收，不会产生真实扣款</p>
            </div>
          </div>
        )}

        {ringPanelOpen && (
          <div className="sheet-layer" role="dialog" aria-modal="true" aria-label="戒指蓝牙连接">
            <button
              className="sheet-backdrop"
              onClick={() => setRingPanelOpen(false)}
              aria-label="关闭戒指连接"
            />
            <div className="order-sheet ring-sheet">
              <div className="sheet-handle" />
              <div className="sheet-heading">
                <div>
                  <small>ZILO RING</small>
                  <h2>连接语音戒指</h2>
                </div>
                <button onClick={() => setRingPanelOpen(false)} aria-label="关闭">
                  <Icon name="X" />
                </button>
              </div>

              <div className={`ring-status-card ${ringConnected ? "is-connected" : ""}`}>
                <span className="ring-status-icon">
                  <Icon name="Bluetooth" />
                </span>
                <div>
                  <small>{ringConnected ? "CONNECTED" : "BLUETOOTH LE"}</small>
                  <strong>{ringMessage}</strong>
                  {ringDeviceId && <p>{ringDeviceId.slice(0, 18)}</p>}
                </div>
                <i />
              </div>

              <div className="ring-guide">
                <b>{ringConnected ? "录音步骤" : "连接步骤"}</b>
                {ringConnected ? (
                  <>
                    <p>1. 点击“等待戒指录音”。</p>
                    <p>2. 长按戒指说话，说完后松开。</p>
                    <p>3. 戒指保存后会自动把录音传到手机。</p>
                  </>
                ) : (
                  <>
                    <p>1. 长按戒指电源键，确认指示灯亮起。</p>
                    <p>2. 点击下方按钮，在系统列表中选择 Ring。</p>
                  </>
                )}
              </div>

              {ringConnected ? (
                <>
                  <div className={`ring-record-card state-${ringRecordingState}`}>
                    <span className="ring-record-dot" />
                    <div>
                      <small>VOICE RECORDING</small>
                      <strong>
                        {ringRecordingState === "waiting" && "等待你长按戒指说话"}
                        {ringRecordingState === "receiving" && "正在接收戒指录音"}
                        {ringRecordingState === "received" && "录音接收完成"}
                        {ringRecordingState === "error" && "录音接收失败"}
                        {ringRecordingState === "idle" && "尚未开始录音测试"}
                      </strong>
                      {ringRecordingBytes > 0 && (
                        <p>
                          文件 #{ringRecordingIndex ?? "—"} ·{" "}
                          {(ringRecordingBytes / 1024).toFixed(1)} KB
                        </p>
                      )}
                    </div>
                  </div>

                  {ringRecordingState === "waiting" ||
                  ringRecordingState === "receiving" ? (
                    <button className="ring-record-cancel" onClick={cancelRingRecording}>
                      取消等待
                    </button>
                  ) : (
                    <button className="primary-action ring-record" onClick={waitForRingRecording}>
                      <Icon name="Mic" />
                      {ringRecordingState === "received" ? "再录一段" : "等待戒指录音"}
                    </button>
                  )}

                  {ringRecordingUrl && ringRecordingState === "received" && (
                    <a
                      className="ring-download"
                      href={ringRecordingUrl}
                      download={`ring-recording-${ringRecordingIndex ?? "latest"}.bin`}
                    >
                      保存原始录音文件
                    </a>
                  )}

                  <button className="ring-disconnect" onClick={disconnectRing} disabled={ringBusy}>
                    {ringBusy ? "正在断开…" : "断开戒指"}
                  </button>
                </>
              ) : (
                <button className="primary-action ring-connect" onClick={connectRing} disabled={ringBusy}>
                  <Icon name="Bluetooth" />
                  {ringBusy ? "正在搜索…" : "搜索并连接戒指"}
                </button>
              )}

              <p className="demo-notice">
                录音为戒指原始 Speex 数据；下一步接入解码和语音识别。
              </p>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
