import type { Metadata } from "next";
import { ConnectScreen } from "@/web/connect/ConnectScreen";

export const metadata: Metadata = {
  title: "Connect your assistant",
  description: "Connect Claude, ChatGPT, Cursor or any MCP client to Twiggy with one address.",
};

export default function ConnectPage() {
  return <ConnectScreen />;
}
