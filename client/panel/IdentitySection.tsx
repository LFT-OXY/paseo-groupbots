import { Modal, SettingsAction, SettingsCard, SettingsInput, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch, useToast, type SettingsInputHandle } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState } from "react";
import { randomSeed } from "../../shared/avatar";
import { avatarStyle, AVATAR_STYLE_OPTIONS } from "../../shared/avatar-options";
import type { Bot, BotAvatar, BotVoice } from "../../shared/bot";
import { Avatar } from "../Avatar";
import type { PanelProps } from "./BotPanel";
import { errorText, nativeTokens } from "../native";
import { canSpeak, speak, useVoices } from "../speech";
import { canPickFiles } from "../web";
import { Button, DrillRow, InputField, SheetActions, TextAreaField } from "./controls";
import { ColourRow, pickPicture, PictureSource } from "./picture";
import { useI18n } from "../i18n";

const DESCRIPTION_MAX = 4000;

export function IdentitySection({ colors, bot, onPatch }: PanelProps) {
  const { bi } = useI18n();
  const avatar = useRef(bot.avatar);
  avatar.current = bot.avatar;
  const setAvatar = (patch: Partial<BotAvatar>) => {
    avatar.current = { ...avatar.current, ...patch };
    onPatch({ avatar: avatar.current });
  };
  const [sheet, setSheet] = useState(false);
  const [nameEmpty, setNameEmpty] = useState(!bot.name.trim());
  const length = bot.description.length;

  return (
    <>
      <SettingsSection title={bi("Avatar", "头像")}>
        <SettingsCard>
          <DrillRow colors={colors} label={bi("Picture", "头像图片")} hint={pictureHint(bot, bi)} hintLines={2} trailing={<Avatar avatar={bot.avatar} size={40} />} onPress={() => setSheet(true)} />
        </SettingsCard>
      </SettingsSection>
      {sheet ? <AvatarEditor colors={colors} bot={bot} setAvatar={setAvatar} onClose={() => setSheet(false)} /> : null}
      <SettingsSection title={bi("Profile", "基本资料")}>
        <SettingsCard>
          <InputField colors={colors}
            label={bi("Name", "名称")}
            error={nameEmpty ? bi("Give the bot a name", "请输入 Bot 名称") : null}
            initialValue={bot.name}
            placeholder={bi("Email Manager", "例如：前端工程师")}
            onChangeText={(name) => {
              setNameEmpty(!name.trim());
              onPatch({ name: name.replace(/\n/g, " ").slice(0, 100) });
            }}
          />
          <InputField colors={colors}
            label={bi("Title", "头衔")}
            hint={bi("One line: what the bot does", "一句话说明该 Bot 的职责")}
            initialValue={bot.title}
            placeholder={bi("Describe what your bot does", "简述该 Bot 的角色定位")}
            onChangeText={(title) => onPatch({ title: title.replace(/\n/g, " ").slice(0, 200) })}
          />
          <TextAreaField
            colors={colors}
            label={bi("Blurb", "简介")}
            hint={bi("Who the bot is. Shown in the bot list and given to the agent.", "介绍该 Bot 的定位，会展示在列表中并注入系统提示词。")}
            error={length >= DESCRIPTION_MAX ? bi("At the {max} character limit", "已达到 {max} 字符上限", { max: DESCRIPTION_MAX }) : null}
            defaultValue={bot.description}
            maxLength={DESCRIPTION_MAX}
            onChangeText={(description) => onPatch({ description: description.slice(0, DESCRIPTION_MAX) })}
            placeholder={bi("Triages my inbox every morning and drafts replies in my voice.", "例如：负责前端页面开发、状态管理与视觉还原。")}
          />
        </SettingsCard>
      </SettingsSection>
      {canSpeak ? <VoiceSection bot={bot} onPatch={onPatch} /> : null}
    </>
  );
}

function pictureHint(bot: Bot, bi: (en: string, zh: string) => string): string {
  if (bot.avatar.imageUrl?.startsWith("data:")) return bi("Your picture", "自定义图片");
  return bot.avatar.imageUrl ? bi("The image from its URL", "来自链接的图片") : AVATAR_STYLE_OPTIONS.find((entry) => entry.value === avatarStyle(bot.avatar.style))!.description;
}

/** Everything about the picture: the face, its colour and shape, or a picture of your own. */
function AvatarEditor({ colors, bot, setAvatar, onClose }: { colors: PanelProps["colors"]; bot: Bot; setAvatar(patch: Partial<BotAvatar>): void; onClose(): void }) {
  const { bi } = useI18n();
  const toast = useToast();
  const [uploading, setUploading] = useState(false);
  const uploadLock = useRef(false), mounted = useRef(true);
  const latestSetAvatar = useRef(setAvatar);
  latestSetAvatar.current = setAvatar;
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const upload = async () => {
    if (uploadLock.current) return;
    uploadLock.current = true;
    setUploading(true);
    try { const imageUrl = await pickPicture(); if (imageUrl && mounted.current) latestSetAvatar.current({ imageUrl }); }
    catch (error) { if (mounted.current) toast.error(errorText(error)); }
    finally { uploadLock.current = false; if (mounted.current) setUploading(false); }
  };
  return (
    <Modal title={bi("Avatar", "头像")} open onOpenChange={(open) => !open && onClose()}>
      <Modal.Content>
        <SettingsCard>
          <SettingsRow label={bi("Picture", "头像图片")} hint={pictureHint(bot, bi)}>
            <Avatar avatar={bot.avatar} size={56} dark={nativeTokens(colors).dark} />
          </SettingsRow>
          <SettingsSelect
            label={bi("Style", "风格")}
            value={bot.avatar.imageUrl ? "custom" : avatarStyle(bot.avatar.style)}
            options={[...AVATAR_STYLE_OPTIONS.map(({ label, value }) => ({ label, value })), ...(bot.avatar.imageUrl ? [{ label: bi("Custom picture", "自定义图片"), value: "custom" }] : [])]}
            onValueChange={(style) => { if (style !== "custom") setAvatar({ style: avatarStyle(style), imageUrl: null }); }}
          />
          <SettingsAction label={bi("New face", "换一个样式")} hint={bi("Draws a different one", "随机生成新的头像")} actionLabel={bi("Reroll", "随机生成")} onPress={() => setAvatar({ seed: randomSeed(), imageUrl: null })} />
          {canPickFiles ? <SettingsAction label={bi("Upload a picture", "上传图片")} hint={bi("Cropped to a square", "自动裁剪为正方形")} actionLabel={uploading ? bi("Loading…", "加载中…") : bi("Upload", "上传")} disabled={uploading} onPress={() => void upload()} /> : null}
          {!bot.avatar.imageUrl ? <>
            <ColourRow colors={colors} value={bot.avatar.palette} onChange={(palette) => setAvatar({ palette })} />
            <AvatarSeed seed={bot.avatar.seed} onChange={(seed) => setAvatar({ seed })} />
          </> : null}
          <SettingsSelect
            label={bi("Shape", "形状")}
            value={bot.avatar.shape}
            options={[
              { label: bi("Circle", "圆形"), value: "circle" },
              { label: bi("Rounded", "圆角"), value: "rounded" },
              { label: bi("Square", "方形"), value: "square" },
            ]}
            onValueChange={(shape) => setAvatar({ shape })}
          />
          <PictureSource colors={colors} imageUrl={bot.avatar.imageUrl} hint={bi("Optional. Replaces the built-in avatar", "可选，将替换内置头像")} placeholder="https://example.com/avatar.png" onChange={(imageUrl) => setAvatar({ imageUrl })} />
        </SettingsCard>
        <SheetActions>
          <Button colors={colors} variant="default" label={bi("Done", "完成")} onPress={onClose} />
        </SheetActions>
      </Modal.Content>
    </Modal>
  );
}

function AvatarSeed({ seed, onChange }: { seed: string; onChange(seed: string): void }) {
  const { bi } = useI18n();
  const input = useRef<SettingsInputHandle>(null);
  useEffect(() => { if (input.current?.getText() !== seed) input.current?.replaceText(seed); }, [seed]);
  return <SettingsInput ref={input} label={bi("Seed", "随机种子")} hint={bi("The same seed and style always draw the same avatar", "相同的种子和风格始终生成相同的头像")} initialValue={seed} onChangeText={(text) => {
    const next = text.slice(0, 200);
    if (next !== text) input.current?.replaceText(next);
    onChange(next);
  }} />;
}

/** The device voice a bot's replies are read in, and whether finished replies are read out. */
function VoiceSection({ bot, onPatch }: Pick<PanelProps, "bot" | "onPatch">) {
  const { bi } = useI18n();
  const voices = useVoices();
  const setVoice = (patch: Partial<BotVoice>) => onPatch({ voice: { ...bot.voice, ...patch } });
  const missing = bot.voice.name !== null && voices.length > 0 && !voices.some((voice) => voice.name === bot.voice.name);
  return (
    <SettingsSection title={bi("Voice", "语音朗读")} info={bi("Replies are read with this computer's voices. Voices differ between devices; a missing one reads with the default.", "使用当前设备的系统语音朗读回复；若指定语音不可用则回退为默认语音。")}>
      <SettingsCard>
        <SettingsSelect
          label={bi("Voice", "语音")}
          hint={missing ? bi("{name} isn't on this device", "当前设备未找到语音「{name}」", { name: bot.voice.name ?? "" }) : undefined}
          value={bot.voice.name ?? ""}
          options={[{ label: bi("Default", "默认"), value: "" }, ...voices.map((voice) => ({ label: voice.name.includes("(") ? voice.name : `${voice.name} (${voice.lang})`, value: voice.name }))]}
          onValueChange={(name) => setVoice({ name: name || null })}
        />
        <SettingsAction label={bi("Hear it", "试听")} hint={bi("Reads a sentence in this voice", "用所选语音试读一句话")} actionLabel={bi("Play", "播放")} onPress={() => speak(`voice-test:${bot.id}`, bi("Hi, I'm {name}.", "你好，我是 {name}。", { name: bot.name || bi("your bot", "你的 Bot") }), bot.voice.name)} />
        <SettingsSwitch label={bi("Read replies aloud", "自动朗读回复")} hint={bi("Reads each reply as it finishes, while its chat is open", "在当前会话打开时，每条回复生成后自动朗读")} value={bot.voice.readReplies} onValueChange={(readReplies) => setVoice({ readReplies })} />
      </SettingsCard>
    </SettingsSection>
  );
}
