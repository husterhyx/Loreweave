import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import TypePalette from "./ColorPalette";
import { Images, ImagePlus, Plus, X } from "lucide-react";
import { invoke, projectApi, type ImageAsset, type ProjectDocument } from "../lib/project-api";
import {
  blankSetting,
  bodyImages,
  MAX_HOVER_ATTRIBUTES,
  type BodyImage,
  nameConflict,
  settingColor,
  settingTypes,
  type BaseType,
  type SettingProfile,
  type TypeColor,
  type TypeColors,
} from "../lib/settings";
import SettingImpact, { type ImpactTimeline } from "./SettingImpact";
import "../styles/settings.css";

const noAssets = new Map<string, string>();
type CoverChoice = BodyImage & { file?: File };

export default function SettingForm({
  projectId,
  timeline,
  docs,
  typeColors,
  doc,
  title,
  onTitle,
  save,
  children,
  basic,
  sources = noAssets,
  onImported,
  onBusyChange,
  maxLength,
  submitLabel,
}: {
  projectId: string;
  timeline?: ImpactTimeline;
  docs: ProjectDocument[];
  typeColors?: TypeColors;
  doc?: ProjectDocument;
  title: string;
  onTitle: (v: string) => void;
  save: (p: SettingProfile, typeColor?: TypeColor) => Promise<void>;
  children?: ReactNode;
  basic?: { create: () => Promise<void>; error: string };
  sources?: ReadonlyMap<string, string>;
  onImported?: (asset: ImageAsset) => void;
  onBusyChange?: (busy: boolean) => void;
  maxLength: number;
  submitLabel?: string;
}) {
  const [p, set] = useState(doc?.setting ?? blankSetting);
  const [custom, setCustom] = useState(false);
  const [pickedColor, pickColor] = useState<TypeColor>();
  const savedColor = p.custom.trim() ? settingColor(p, typeColors) : "violet";
  const color = pickedColor ?? savedColor;
  const [types, setTypes] = useState<Record<string, BaseType> | null>(null);
  const [busy, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const preview = !basic && doc && !doc.recovery && (doc.setting?.base ?? "general") !== p.base;
  const waiting = preview && (checking || timeline?.timelineStatus === "loading" ||
    (timeline?.workspaceStatus ?? "ready") !== "ready");
  function setBusy(value: boolean) {
    setSaving(value);
    onBusyChange?.(value);
  }
  const [error, setError] = useState("");
  const [gallery, setGallery] = useState(false);
  const [choice, choose] = useState<CoverChoice>();
  const [failedCover, setFailedCover] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const isSetting = !basic;
  const images = useMemo(
    () => (doc?.content ? bodyImages(doc.content, sources) : []),
    [doc?.content, sources],
  );
  const cover = choice?.src ?? (p.coverAssetId && sources.get(p.coverAssetId));
  const visibleCount = p.attributes.filter((a) => a.showOnHover).length;
  useEffect(
    () => () => {
      if (choice?.file) URL.revokeObjectURL(choice.src);
    },
    [choice],
  );
  function selectCover(next?: CoverChoice) {
    choose(next);
    change({ coverAssetId: next?.assetId });
    setGallery(false);
  }
  function selectFile(file?: File) {
    if (!file) return;
    if (!/\.(png|jpe?g|gif|webp|avif)$/i.test(file.name) || !file.size || file.size > 20 * 1024 * 1024)
      return setError("请选择不超过 20 MB 的 PNG、JPG、GIF、WebP 或 AVIF 图片。");
    selectCover({ file, src: URL.createObjectURL(file) });
  }
  useEffect(() => {
    if (!isSetting) return;
    let live = true;
    void invoke<Record<string, BaseType>>("list_setting_types", { projectId })
      .then((v) => {
        if (live) setTypes(v);
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [projectId, isSetting]);
  const subtypes = new Map<string, BaseType>(Object.entries(types ?? {}));
  for (const d of docs) {
    if (!d.recovery && d.setting?.custom && !subtypes.has(d.setting.custom))
      subtypes.set(d.setting.custom, d.setting.base);
  }
  // A recovered type is not in the destination catalog until publication.
  // Keep it selectable even while the catalog loads and after switching away.
  const draftType = doc?.recovery && doc.setting?.custom ? doc.setting : undefined;
  const missingType = draftType && !subtypes.has(draftType.custom) ? draftType : undefined;
  if (missingType) subtypes.set(missingType.custom, missingType.base);
  const projectBase = subtypes.get(p.custom);
  const typeConflict = !custom && projectBase && projectBase !== p.base;
  const options = Object.entries(settingTypes).map(([base, name]) => (
    <option key={base} value={base}>
      {name}
    </option>
  ));
  const change = (patch: Partial<SettingProfile>) => {
    set({ ...p, ...patch });
    setError("");
  };
  const alias = (index: number, patch: Partial<SettingProfile["aliases"][number]>) =>
    change({ aliases: p.aliases.map((a, i) => (i === index ? { ...a, ...patch } : a)) });
  const attr = (index: number, patch: Partial<SettingProfile["attributes"][number]>) =>
    change({ attributes: p.attributes.map((a, i) => (i === index ? { ...a, ...patch } : a)) });
  async function submit() {
    if (typeConflict || waiting) return;
    const clean = {
      ...p,
      summary: p.summary.trim(),
      custom: p.custom.trim(),
      aliases: p.aliases.map((a) => ({ ...a, name: a.name.trim() })),
      attributes: p.attributes.map((a) => ({ ...a, key: a.key.trim(), value: a.value.trim() })),
    };
    if (!title.trim() || !clean.summary || (custom && !clean.custom))
      return setError("请填写名称、类型和简短介绍。");
    const conflict = nameConflict(docs, doc?.id ?? "", title.trim(), clean);
    if (conflict) return setError(conflict);
    if (choice?.file && cover === failedCover) return setError("无法读取这张图片，请重新选择。");
    setBusy(true);
    try {
      if (choice && !choice.assetId) {
        const file = choice.file;
        const asset = file
          ? await projectApi.importImageBytes(
              projectId,
              Array.from(new Uint8Array(await file.arrayBuffer())),
              file.name.split(".").pop()!.toLowerCase(),
            )
          : await projectApi.importRemoteImage(projectId, choice.src);
        onImported?.(asset);
        clean.coverAssetId = asset.id;
        // A revision conflict may leave the form open. Reuse the imported copy on retry.
        set((current) => ({ ...current, coverAssetId: asset.id }));
        choose(undefined);
      }
      if (preview && timeline && !timeline.timelineCurrent()) throw Error("资料已更新，请核对最新影响后再次保存。");
      if (clean.custom && color !== savedColor) await save(clean, color);
      else await save(clean);
    } catch (e) {
      setError(String(e).replace("INVALID_ARGUMENT: ", ""));
    } finally {
      setBusy(false);
    }
  }
  // Keep this component mounted across category switches so the setting draft survives.
  if (basic)
    return (
      <form
        className="lw-setting-form"
        onSubmit={async (e) => {
          e.preventDefault();
          if (busy) return;
          setBusy(true);
          try {
            await basic.create();
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="lw-form-scroll" inert={busy}>
          {children}
          <label>
            名称
            <input
              autoFocus
              value={title}
              maxLength={maxLength}
              placeholder="文档标题"
              onChange={(e) => onTitle(e.target.value)}
            />
          </label>
        </div>
        {basic.error && (
          <p className="form-error" role="alert">
            {basic.error}
          </p>
        )}
        <button type="submit" disabled={busy} className="primary-action">
          创建文档
        </button>
      </form>
    );
  return (
    <form
      className="lw-setting-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy) void submit();
      }}
    >
      <div className="lw-form-scroll" inert={busy}>
        {children}
        <div className="lw-form-pair">
          <label>
            名称 *
            <input
              required
              autoFocus
              value={title}
              maxLength={maxLength}
              placeholder="例如 阿禾"
              onChange={(e) => {
                onTitle(e.target.value);
                setError("");
              }}
            />
          </label>
          <label>
            主类型 *
            <select
              value={typeConflict ? "conflict" : custom ? "new" : p.custom ? "custom:" + p.custom : p.base}
              onChange={(e) => {
                const key = e.target.value;
                pickColor(undefined);
                setCustom(key === "new");
                if (key.startsWith("custom:"))
                  change({ custom: key.slice(7), base: subtypes.get(key.slice(7))! });
                else change({ custom: "", base: key === "new" ? p.base : (key as BaseType) });
              }}
            >
              {options}
              {typeConflict && <option value="conflict" disabled>{p.custom} · {settingTypes[p.base]}（同名冲突）</option>}
              {[...subtypes].map(([t, b]) => (
                <option key={t} value={"custom:" + t}>
                  {t} · {settingTypes[b]}{types && t === missingType?.custom ? "（转正时创建）" : ""}
                </option>
              ))}
              <option value="new">＋ 自定义类型</option>
            </select>
          </label>
        </div>
        {typeConflict && (
          <p className="form-error" role="alert">
            当前项目的「{p.custom}」继承「{settingTypes[projectBase]}」，草稿中继承「{settingTypes[p.base]}」。
            请选择项目已有类型，或用其他名称新建类型。
          </p>
        )}
        {custom && (
          <div className="lw-form-pair">
            <label>
              新类型名称 *
              <input
                required
                maxLength={32}
                placeholder="例如 神明"
                value={p.custom}
                onChange={(e) => change({ custom: e.target.value })}
              />
            </label>
            <label>
              继承功能 *
              <select value={p.base} onChange={(e) => change({ base: e.target.value as BaseType })}>
                {options}
              </select>
            </label>
          </div>
        )}
        {(custom || p.custom) && (
          <div>
            <TypePalette label="类型颜色" value={color} onChange={pickColor} />
            <small>保存后，当前项目中该类型的所有设定都会使用此颜色。</small>
          </div>
        )}
        {preview && (
          <SettingImpact projectId={projectId} docs={docs} ids={[doc.id]} next={p.base}
            timeline={timeline} onChecking={setChecking} />
        )}
        <label>
          简短介绍 *
          <textarea
            required
            rows={3}
            maxLength={300}
            placeholder="用一两句话介绍这项设定"
            value={p.summary}
            onChange={(e) => change({ summary: e.target.value })}
          />
        </label>
        <div className="lw-cover">
          {cover && cover !== failedCover && (
            <img
              className="lw-cover-image"
              src={cover}
              alt="设定封面"
              referrerPolicy="no-referrer"
              onError={() => setFailedCover(cover)}
            />
          )}
          <div>
            <div className="lw-cover-actions">
              <b>设定封面</b>
              <input
                ref={picker}
                type="file"
                hidden
                aria-label="选择本地封面"
                accept=".png,.jpg,.jpeg,.gif,.webp,.avif"
                onChange={(e) => {
                  selectFile(e.target.files?.[0]);
                  e.target.value = "";
                }}
              />
              <button type="button" onClick={() => picker.current?.click()}>
                <ImagePlus size={14} />
                {cover ? "更换图片" : "上传图片"}
              </button>
              {images.length > 0 && (
                <button type="button" aria-expanded={gallery} onClick={() => setGallery(!gallery)}>
                  <Images size={14} />
                  从正文选取
                </button>
              )}
              {(cover || p.coverAssetId) && (
                <button type="button" onClick={() => selectCover()}>
                  移除封面
                </button>
              )}
            </div>
            <small>
              {(cover && cover === failedCover) || (!cover && p.coverAssetId)
                ? "无法显示封面，请重新选择。"
                : choice && !choice.assetId && !choice.file
                  ? "保存时将下载这张在线图片到项目中。"
                  : "选填，显示在设定资料和悬浮卡片中。"}
            </small>
          </div>
        </div>
        {gallery && (
          <div className="lw-cover-gallery" aria-label="正文图片">
            {images.map((image, i) => (
              <button
                key={image.src}
                type="button"
                aria-label={"选择正文图片 " + (i + 1)}
                aria-pressed={cover === image.src}
                onClick={() => selectCover(image)}
              >
                <img src={image.src} loading="lazy" alt="" referrerPolicy="no-referrer" />
                {!image.assetId && <span>在线</span>}
              </button>
            ))}
          </div>
        )}
        <div className="lw-field-head">
          <b>别名</b>
          <button
            type="button"
            disabled={p.aliases.length >= 64}
            onClick={() => change({ aliases: [...p.aliases, { name: "", auto: false }] })}
          >
            <Plus size={14} /> 添加别名
          </button>
        </div>
        <small>别名可用于搜索。建议只为专属称呼开启自动关联，已有引用保持不变。</small>
        {p.aliases.map((a, i) => (
          <div className="lw-form-row" key={i}>
            <input
              aria-label="别名"
              placeholder="例如 小禾"
              required
              maxLength={100}
              value={a.name}
              onChange={(e) => alias(i, { name: e.target.value })}
            />
            <label>
              <input
                type="checkbox"
                checked={a.auto}
                onChange={(e) => alias(i, { auto: e.target.checked })}
              />
              自动关联
            </label>
            <button
              type="button"
              aria-label="删除别名"
              onClick={() => change({ aliases: p.aliases.filter((_, j) => j !== i) })}
            >
              <X size={15} />
            </button>
          </div>
        ))}
        <div className="lw-field-head">
          <b>自定义属性</b>
          <button
            type="button"
            disabled={p.attributes.length >= 64}
            onClick={() => change({ attributes: [...p.attributes, { key: "", value: "" }] })}
          >
            <Plus size={14} /> 添加属性
          </button>
        </div>
        {p.attributes.length > 0 && (
          <small>
            勾选要在悬浮卡片中显示的属性（{visibleCount}/{MAX_HOVER_ATTRIBUTES}）
          </small>
        )}
        {p.attributes.map((a, i) => (
          <div className="lw-form-row" key={i}>
            <input
              aria-label="属性名"
              required
              maxLength={60}
              value={a.key}
              placeholder="属性名"
              onChange={(e) => attr(i, { key: e.target.value })}
            />
            <input
              aria-label="属性值"
              required
              maxLength={500}
              value={a.value}
              placeholder="内容"
              onChange={(e) => attr(i, { value: e.target.value })}
            />
            <label>
              <input
                type="checkbox"
                checked={!!a.showOnHover}
                disabled={!a.showOnHover && visibleCount >= MAX_HOVER_ATTRIBUTES}
                onChange={(e) => attr(i, { showOnHover: e.target.checked })}
              />
              悬浮显示
            </label>
            <button
              type="button"
              aria-label="删除属性"
              onClick={() => change({ attributes: p.attributes.filter((_, j) => j !== i) })}
            >
              <X size={15} />
            </button>
          </div>
        ))}
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <button className="primary-action" type="submit" disabled={busy || typeConflict || waiting}>
        {busy ? "正在保存…" : submitLabel ?? (doc ? "保存设定" : "创建设定")}
      </button>
    </form>
  );
}
