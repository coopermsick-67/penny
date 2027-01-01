import "./globals.css";
import "./app.css";
export const metadata = {
  title: "PennyScope",
  description: "Penny and clearance deals at nearby stores.",
  icons: { icon: "/favicon.svg" },
  appleWebApp: {
    capable: true,
    title: "PennyScope",
    statusBarStyle: "black-translucent",
  },
};
export const viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#101114",
};
export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
