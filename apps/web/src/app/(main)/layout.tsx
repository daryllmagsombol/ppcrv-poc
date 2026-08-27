import AppHeader from "./app-header";

export default function MainLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <>
      <header className="relative z-40 bg-surface shadow-header">
        <AppHeader />
      </header>
      {children}
    </>
  );
}
