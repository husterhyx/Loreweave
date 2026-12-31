import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowUp, Check, RotateCcw } from "lucide-react";
import { initialProfile, libraryApi, projectTypes, type Profile } from "../lib/memory";
import presets from "../lib/workbenchPresets.json";
import { invoke } from "../lib/project-api";
import type { Scene } from "../lib/scenes";
import "../styles/workbench.css";

export const moduleNames = {
  memory: "项目记忆",
  branches: "剧情结构",
  timeline: "时间线",
  relations: "关系中心",
  review: "审阅中心",
  check: "本地检查",
  scenes: "场景板",
  flags: "伏笔",
};
type Module = keyof typeof moduleNames;
type Layout = { order: Module[]; hidden: Module[]; compact: boolean };
const all = Object.keys(moduleNames) as Module[];
export function preset(type: Profile["projectType"]): Layout {
  return normalizeLayout(presets[type]);
}
export function layoutFor(profile?: Profile): Layout {
  return normalizeLayout(profile?.modules?.workbench as Partial<Layout> | undefined);
}
function normalizeLayout(saved?: { order?: string[]; hidden?: string[]; compact?: boolean }): Layout {
  const order = Array.isArray(saved?.order) ? saved.order.filter((k): k is Module => all.some((m) => m === k)) : [];
  return {
    order: [...new Set([...order, ...all])],
    hidden: all.filter((k) => Array.isArray(saved?.hidden) && saved.hidden.includes(k)),
    compact: saved?.compact === true,
  };
}
export function withLayout(p: Profile, layout = preset(p.projectType)): Profile {
  return { ...p, modules: { ...p.modules, workbench: layout } };
}
type Data = { profile: Profile; plans: Scene[] };
export function useWorkbench(id?: string) {
  const [loaded, set] = useState<{
    id: string; request: number; profile: Profile; plans?: Scene[];
    briefStatus: "loading" | "ready" | "failed"; error?: string;
  }>();
  const seq = useRef(0);
  const refresh = useCallback(async (saved?: Profile) => {
    const n = ++seq.current;
    if (!id) return;
    // The save response already contains the committed brief. Other reloads
    // may reuse the old layout, but must not offer the old brief for copying.
    set(previous => {
      const old = previous?.id === id ? previous : undefined;
      return { id, request:n, plans:old?.plans, profile:saved ?? old?.profile ?? initialProfile,
        briefStatus:saved ? "ready" : "loading" };
    });
    try {
      const data = await invoke<Data>("project_workbench", { projectId: id });
      if (n === seq.current) {
        set({ ...data, id, request:n, briefStatus:"ready" });
      }
    } catch (e) {
      if (n === seq.current) set(old => old?.request === n
        ? { ...old, briefStatus:"failed", error:"工作台暂时无法读取。" + String(e) } : old);
    }
  }, [id]);
  useEffect(() => {
    void refresh();
    return () => {
      seq.current++;
    };
  }, [refresh]);
  const data = loaded?.id === id ? loaded : undefined;
  const profile = data?.profile ?? initialProfile;
  const layout = layoutFor(profile);
  const shown = (key: Module) => !layout.hidden.includes(key);
  return { profile, layout, shown, plans: data?.plans ?? [], ready: !!data?.plans, error:data?.error ?? "", refresh,
    briefStatus:data?.briefStatus ?? "loading",
    briefCurrent:() => data?.briefStatus === "ready" && data.request === seq.current };
}

export function LayoutFields({
  layout,
  change,
  type,
}: {
  layout: Layout;
  change: (v: Layout) => void;
  type: Profile["projectType"];
}) {
  const rows = layout.order.filter((m) => m !== "flags");
  function shift(i: number, d: number) {
    const order = rows.slice();
    [order[i], order[i + d]] = [order[i + d], order[i]];
    change({ ...layout, order: [...order, "flags"] });
  }
  function toggle(m: Module) {
    change({
      ...layout,
      hidden: layout.hidden.includes(m) ? layout.hidden.filter((x) => x !== m) : [...layout.hidden, m],
    });
  }
  return (
    <div className="lw-layout">
      <div>
        <strong>侧栏快捷入口</strong>
        <button type="button" onClick={() => change(preset(type))}>
          <RotateCcw size={13} />
          恢复{projectTypes[type]}预设
        </button>
      </div>
      {rows.map((m, i) => (
        <div key={m}>
          <label>
            <input type="checkbox" checked={!layout.hidden.includes(m)} onChange={() => toggle(m)} />
            {moduleNames[m]}
          </label>
          <button type="button" title={"上移" + moduleNames[m]} disabled={!i} onClick={() => shift(i, -1)}>
            <ArrowUp size={14} />
          </button>
          <button
            type="button"
            title={"下移" + moduleNames[m]}
            disabled={i === rows.length - 1}
            onClick={() => shift(i, 1)}
          >
            <ArrowDown size={14} />
          </button>
        </div>
      ))}
      <label>
        <input type="checkbox" checked={!layout.hidden.includes("flags")} onChange={() => toggle("flags")} />
        正文侧栏显示伏笔工具
      </label>
      <label>
        <input
          type="checkbox"
          checked={layout.compact}
          onChange={() => change({ ...layout, compact: !layout.compact })}
        />
        紧凑排列，为文档目录留出更多空间
      </label>
      <small>隐藏入口会保留项目数据和原有标记。随时可在工作台设置中重新显示。</small>
    </div>
  );
}

export function NewLayout({ profile, change }: { profile: Profile; change: (p: Profile) => void }) {
  const layout = profile.modules.workbench ? layoutFor(profile) : preset(profile.projectType);
  return (
    <details className="lw-new-layout">
      <summary>
        工作台 · {projectTypes[profile.projectType]}预设　
        {layout.order.filter((m) => m !== "flags" && !layout.hidden.includes(m)).length} 个入口
      </summary>
      <LayoutFields
        type={profile.projectType}
        layout={layout}
        change={(value) => change(withLayout(profile, value))}
      />
    </details>
  );
}
export function WorkbenchSettings({
  id,
  profile,
  done,
  close,
}: {
  id: string;
  profile: Profile;
  done: () => void;
  close: () => void;
}) {
  const [layout, change] = useState(() => layoutFor(profile));
  const [busy, saving] = useState(false);
  const [error, fail] = useState("");
  async function save() {
    if (busy) return;
    saving(true);
    try {
      const fresh = await libraryApi.load(id);
      if (JSON.stringify(layoutFor(fresh.profile)) !== JSON.stringify(layoutFor(profile)))
        throw Error("布局已更新，请重新打开设置");
      await libraryApi.save(id, fresh.revision, {
        type: "profile",
        profile: withLayout(fresh.profile, layout),
      });
      done();
    } catch (e) {
      fail(String(e));
      saving(false);
    }
  }
  return (
    <div className="overlay lw-setup" onMouseDown={busy ? undefined : close}>
      <section role="dialog" aria-label="工作台设置" onMouseDown={(e) => e.stopPropagation()}>
        <header>
          <b>工作台设置</b>
          <small>仅当前项目 · {profile.customName || projectTypes[profile.projectType]}</small>
          <button title="关闭" disabled={busy} onClick={close}>
            ×
          </button>
        </header>
        <LayoutFields type={profile.projectType} layout={layout} change={change} />
        {error && <p role="alert">{error}</p>}
        <footer>
          <button disabled={busy} onClick={close}>
            取消
          </button>
          <button disabled={busy} className="sc-primary" onClick={() => void save()}>
            <Check size={15} />
            应用布局
          </button>
        </footer>
      </section>
    </div>
  );
}
