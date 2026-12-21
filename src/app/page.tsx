export default function Home() {
  return (
    <main className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
      <p className="text-5xl" aria-hidden>
        🪔
      </p>
      <h1 className="text-3xl font-semibold tracking-tight" style={{ color: "var(--lamp)" }}>
        Twiggy Genie
      </h1>
      <p className="max-w-md text-sm opacity-70">
        The kitchen is being built. The catalogue, the safety rules and the database are in place; the API, the MCP
        server and Genie come next.
      </p>
    </main>
  );
}
