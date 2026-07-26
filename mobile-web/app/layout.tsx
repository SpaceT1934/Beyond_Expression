import type { Metadata } from "next";
import "./globals.css";

const assetBase = process.env.NEXT_PUBLIC_BASE_PATH || "";

export const metadata: Metadata = {
  metadataBase: new URL("https://rover-go-delivery.ziajan1934.chatgpt.site"),
  title: "表达无界 Beyond Expression — AI 机器人配送",
  description: "随意交互下单，剩下的交给我。",
  icons: {
    icon: `${assetBase}/favicon.svg`,
    shortcut: `${assetBase}/favicon.svg`,
  },
  openGraph: {
    title: "表达无界 Beyond Expression",
    description: "随意交互下单，剩下的交给我。",
    images: [`${assetBase}/og.png`],
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "表达无界 Beyond Expression",
    description: "随意交互下单，剩下的交给我。",
    images: [`${assetBase}/og.png`],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
