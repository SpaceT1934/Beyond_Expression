import type { Metadata } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  metadataBase: new URL("https://beyond-expression-wallboard.ziajan1934.chatgpt.site"),
  title: "表达无界 · Beyond Expression",
  description: "表达无界多机器人 Agent 智能配送系统浅绿色像素风大屏。",
  openGraph: {
    title: "表达无界 · Beyond Expression",
    description: "AI 配送订单接入与多 Agent 安全模拟大屏。",
    type: "website",
    images: ["/og.png"],
  },
  twitter: {
    card: "summary_large_image",
    title: "表达无界 · Beyond Expression",
    description: "AI 配送订单接入与多 Agent 安全模拟大屏。",
    images: ["/og.png"],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body className={`${geistSans.variable} ${geistMono.variable}`}>
        {children}
      </body>
    </html>
  );
}
