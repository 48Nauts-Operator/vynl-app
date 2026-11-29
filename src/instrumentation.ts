export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // VYNL-27: nightly/weekly track analysis; does nothing until Settings switches it on.
    const { startAnalysisSchedule } = await import("./lib/analysis-schedule");
    startAnalysisSchedule();
  }
  if (
    typeof globalThis.localStorage !== "undefined" &&
    typeof globalThis.localStorage.getItem !== "function"
  ) {
    const storage = new Map<string, string>();
    (globalThis as any).localStorage = {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, String(value));
      },
      removeItem: (key: string) => {
        storage.delete(key);
      },
      clear: () => {
        storage.clear();
      },
      get length() {
        return storage.size;
      },
      key: (index: number) => [...storage.keys()][index] ?? null,
    };
  }
}
