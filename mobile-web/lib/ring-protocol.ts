const HEADER_MAGIC = 0x3f;
const HEADER_SIZE = 11;
const MAX_BODY_LENGTH = 5120;
const AUDIO_DATA_FRAME = 0x0505;

export type RingAudioProgress = {
  fileIndex: number;
  receivedBytes: number;
  isEndSeen: boolean;
};

export type RingAudioRecording = {
  fileIndex: number;
  bytes: Uint8Array;
};

type AudioFrame = {
  fileIndex: number;
  offset: number;
  isEnd: boolean;
  data: Uint8Array;
};

type ReceiverCallbacks = {
  onProgress: (progress: RingAudioProgress) => void;
  onComplete: (recording: RingAudioRecording) => void;
  onError: (message: string) => void;
};

function crc16(data: Uint8Array) {
  let crc = 0xffff;
  for (const byte of data) {
    crc = ((crc >>> 8) | ((crc << 8) & 0xffff)) & 0xffff;
    crc ^= byte;
    crc ^= (crc & 0xff) >>> 4;
    crc ^= ((crc << 8) << 4) & 0xffff;
    crc ^= (((crc & 0xff) << 4) << 1) & 0xffff;
  }
  return crc & 0xffff;
}

function parseAudioFrame(body: Uint8Array): AudioFrame {
  if (body.byteLength < 15) throw new Error("录音数据帧过短");
  const view = new DataView(body.buffer, body.byteOffset, body.byteLength);
  const errorCode = view.getUint16(0);
  if (errorCode !== 0) throw new Error(`戒指返回错误码 ${errorCode}`);

  const fileIndex = view.getUint32(2);
  const offset = view.getUint32(6);
  const frameSize = view.getUint32(10);
  const isEnd = view.getUint8(14) !== 0;
  if (body.byteLength - 15 !== frameSize) {
    throw new Error(`录音帧长度不一致：${frameSize}/${body.byteLength - 15}`);
  }
  return { fileIndex, offset, isEnd, data: body.slice(15) };
}

export class RingAudioReceiver {
  private packetBuffer = new Uint8Array();
  private frames = new Map<number, Uint8Array>();
  private fileIndex: number | null = null;
  private endOffset: number | null = null;

  constructor(private callbacks: ReceiverCallbacks) {}

  reset() {
    this.packetBuffer = new Uint8Array();
    this.frames.clear();
    this.fileIndex = null;
    this.endOffset = null;
  }

  feed(chunk: Uint8Array) {
    const merged = new Uint8Array(this.packetBuffer.length + chunk.length);
    merged.set(this.packetBuffer);
    merged.set(chunk, this.packetBuffer.length);
    this.packetBuffer = merged;

    try {
      this.readPackets();
    } catch (error) {
      this.reset();
      this.callbacks.onError(error instanceof Error ? error.message : "录音协议解析失败");
    }
  }

  private readPackets() {
    while (this.packetBuffer.length) {
      const magicIndex = this.packetBuffer.indexOf(HEADER_MAGIC);
      if (magicIndex < 0) {
        this.packetBuffer = new Uint8Array();
        return;
      }
      if (magicIndex > 0) this.packetBuffer = this.packetBuffer.slice(magicIndex);
      if (this.packetBuffer.length < HEADER_SIZE) return;

      const header = new DataView(
        this.packetBuffer.buffer,
        this.packetBuffer.byteOffset,
        this.packetBuffer.byteLength,
      );
      const command = header.getUint16(3);
      const bodyLength = header.getUint32(5);
      const expectedCrc = header.getUint16(9);
      if (bodyLength > MAX_BODY_LENGTH) throw new Error(`戒指数据包过大：${bodyLength}`);

      const packetLength = HEADER_SIZE + bodyLength;
      if (this.packetBuffer.length < packetLength) return;
      const body = this.packetBuffer.slice(HEADER_SIZE, packetLength);
      this.packetBuffer = this.packetBuffer.slice(packetLength);

      if (bodyLength && crc16(body) !== expectedCrc) {
        throw new Error("录音数据校验失败，请重新录制");
      }
      if (command === AUDIO_DATA_FRAME) this.addAudioFrame(parseAudioFrame(body));
    }
  }

  private addAudioFrame(frame: AudioFrame) {
    if (this.fileIndex === null || this.fileIndex !== frame.fileIndex) {
      this.frames.clear();
      this.fileIndex = frame.fileIndex;
      this.endOffset = null;
    }
    this.frames.set(frame.offset, frame.data);
    if (frame.isEnd) this.endOffset = frame.offset + frame.data.length;

    let contiguousBytes = 0;
    for (const [offset, data] of [...this.frames.entries()].sort((a, b) => a[0] - b[0])) {
      if (offset > contiguousBytes) break;
      contiguousBytes = Math.max(contiguousBytes, offset + data.length);
    }
    this.callbacks.onProgress({
      fileIndex: frame.fileIndex,
      receivedBytes: contiguousBytes,
      isEndSeen: this.endOffset !== null,
    });

    if (this.endOffset === null || contiguousBytes < this.endOffset) return;
    const recording = new Uint8Array(this.endOffset);
    for (const [offset, data] of this.frames) {
      recording.set(data.slice(0, Math.max(0, this.endOffset - offset)), offset);
    }
    this.callbacks.onComplete({ fileIndex: frame.fileIndex, bytes: recording });
    this.reset();
  }
}
