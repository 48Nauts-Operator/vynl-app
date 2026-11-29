"use client";

import { useCallback, useEffect, useState } from "react";
import { Brain, ChevronDown, Loader2, CheckCircle2, XCircle } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";

interface Status { enabled: boolean; hasKey: boolean; active: boolean; model: string }
interface KeyMeta { source: "db" | "env" | "none"; value: string | null }
type TestResult = { ok: true; model: string; latencyMs: number; sample: string | null } | { ok: false; message: string };

/** Settings → Jev (TypeSafe): on/off switch, API key, connection test. */
export function JevSettingsCard({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [keyMeta, setKeyMeta] = useState<KeyMeta | null>(null);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<TestResult | null>(null);

  const load = useCallback(async () => {
    try {
      const [s, k] = await Promise.all([
        fetch("/api/settings/jev").then((r) => r.json()),
        fetch("/api/settings/keys").then((r) => r.json()),
      ]);
      setStatus(s);
      setKeyMeta(k.keys?.typesafe ?? null);
    } catch {}
  }, []);
  useEffect(() => { load(); }, [load]);

  const setEnabled = async (enabled: boolean) => {
    setStatus((s) => (s ? { ...s, enabled, active: enabled && s.hasKey } : s));
    await fetch("/api/settings/features", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "jev", enabled }),
    }).catch(() => {});
    load();
  };

  const saveKey = async (value: string) => {
    setSaving(true);
    setTest(null);
    try {
      await fetch("/api/settings/keys", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: "typesafe", value }),
      });
      setDraft("");
      await load();
    } finally {
      setSaving(false);
    }
  };

  const runTest = async () => {
    setTesting(true);
    setTest(null);
    try {
      setTest(await fetch("/api/settings/jev", { method: "POST" }).then((r) => r.json()));
    } catch (err) {
      setTest({ ok: false, message: String(err) });
    } finally {
      setTesting(false);
    }
  };

  const badge = !status ? null : status.active ? (
    <Badge className="text-xs">Active</Badge>
  ) : status.enabled ? (
    <Badge variant="outline" className="text-xs text-amber-400 border-amber-400/30">Needs API key</Badge>
  ) : (
    <Badge variant="secondary" className="text-xs">Off</Badge>
  );

  return (
    <Card>
      <CardHeader className="cursor-pointer select-none" onClick={onToggle}>
        <CardTitle className="flex items-center gap-2">
          <Brain className="h-5 w-5" />
          Jev (TypeSafe)
          {badge}
          <ChevronDown className={`h-4 w-4 ml-auto transition-transform ${open ? "" : "-rotate-90"}`} />
        </CardTitle>
      </CardHeader>
      {open && (
        <CardContent className="space-y-4">
          <div className="flex items-center justify-between p-3 rounded-lg bg-secondary/10 border border-border">
            <div className="min-w-0 mr-4">
              <p className="text-sm font-medium">Use Jev</p>
              <p className="text-xs text-muted-foreground">
                Jev answers judgement calls, such as which of your genres a search like &quot;Film-Music&quot; means.
                Only track metadata is sent to TypeSafe, never audio. When off, or without a key, Vynl works as before.
              </p>
            </div>
            <Switch id="jev-enabled" checked={!!status?.enabled} onCheckedChange={setEnabled} disabled={!status} />
          </div>

          <div className="space-y-2">
            <Label htmlFor="jev-key" className="flex items-center gap-2">
              TypeSafe API key
              {keyMeta?.source === "env" && (
                <Badge variant="outline" className="text-[10px] text-amber-400 border-amber-400/30">from environment</Badge>
              )}
            </Label>
            <div className="flex gap-2">
              <Input
                id="jev-key"
                type="password"
                autoComplete="off"
                placeholder={keyMeta?.value ?? "Paste your TypeSafe API key"}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                className="flex-1 font-mono"
              />
              <Button onClick={() => saveKey(draft.trim())} disabled={saving || !draft.trim()}>
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save"}
              </Button>
              {keyMeta?.source === "db" && (
                <Button variant="outline" onClick={() => saveKey("")} disabled={saving}>Remove</Button>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              Get a key at{" "}
              <a href="https://typesafe.ai" target="_blank" rel="noreferrer" className="underline">typesafe.ai</a>.
              It stays on the server and is shown masked.
            </p>
          </div>

          <div className="flex items-center gap-3 flex-wrap">
            <Button variant="secondary" onClick={runTest} disabled={testing || !status?.hasKey}>
              {testing && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              Test connection
            </Button>
            {test && test.ok && (
              <span className="flex items-center gap-1.5 text-xs text-green-400">
                <CheckCircle2 className="h-4 w-4" />
                Connected to {test.model} in {test.latencyMs} ms{test.sample ? ` · ${test.sample}` : ""}
              </span>
            )}
            {test && !test.ok && (
              <span className="flex items-center gap-1.5 text-xs text-red-400">
                <XCircle className="h-4 w-4" />
                {test.message}
              </span>
            )}
          </div>
        </CardContent>
      )}
    </Card>
  );
}
