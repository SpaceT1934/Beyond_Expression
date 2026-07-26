import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "com.rovergo.delivery",
  appName: "ROVER GO",
  webDir: "out",
  plugins: {
    BluetoothLe: {
      displayStrings: {
        scanning: "正在搜索附近的戒指…",
        cancel: "取消",
        availableDevices: "选择戒指",
        noDeviceFound: "没有发现戒指，请确认戒指已经开机",
      },
    },
  },
};

export default config;
