import type { PluginTheme } from "@getpaseo/plugin";
import { Modal, SettingsAction, SettingsCard, SettingsInput, SettingsRow, SettingsSection, useToast } from "@getpaseo/plugin/client/ui";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { bookmarkKey, setMessageBookmark, type MessageBookmark } from "../../shared/bookmarks";
import { isChatDeleted, resolveChatTitle } from "../../shared/chat";
import { isChatDeletionPending } from "../lib/delete-chat";
import { errorText } from "../native";
import { useBotSettings } from "../useBotSettings";
import { useI18n } from "../i18n";

type Colors = PluginTheme["colors"];

export function useMessageBookmarks(botId: string, hostId: string, chatId: string | null) {
  const { settings, commit } = useBotSettings();
  const toast = useToast();
  const { bi } = useI18n();
  const pending = useRef(new Set<string>());
  const entries = settings.status === "ready" ? settings.values.bookmarks : undefined;
  const bookmarks = useMemo(() => (entries ?? []).filter((entry) => entry.botId === botId && entry.hostId === hostId), [entries, botId, hostId]);
  const savedRows = useMemo(() => new Set(bookmarks.filter((entry) => entry.chatId === chatId).map((entry) => entry.rowKey)), [bookmarks, chatId]);
  const change = async (bookmark: MessageBookmark, saved: boolean) => {
    const key = bookmarkKey(bookmark);
    if (pending.current.has(key)) return;
    pending.current.add(key);
    try {
      let skipped = false;
      const ok = await commit((values) => {
        skipped = saved && (isChatDeleted(values.ui?.deletedChatKeys, bookmark.hostId, bookmark.chatId) || isChatDeletionPending(bookmark.hostId, bookmark.chatId));
        return skipped ? values : { ...values, bookmarks: setMessageBookmark(values.bookmarks ?? [], bookmark, saved) };
      });
      if (ok && !skipped) toast.show(saved ? bi("Message saved", "已收藏消息") : bi("Bookmark removed", "已取消收藏"), { variant: "success" });
    } catch (error) { toast.error(errorText(error)); }
    finally { pending.current.delete(key); }
  };
  return { bookmarks, savedRows, ready: settings.status === "ready", change };
}

export function BookmarksSheet({ botName, bookmarks, chatTitles, onOpen, onRemove, onClose }: { colors: Colors; botName: string; bookmarks: readonly MessageBookmark[]; chatTitles?: Readonly<Record<string, string>>; onOpen(bookmark: MessageBookmark): void; onRemove(bookmark: MessageBookmark): void; onClose(): void }) {
  const { bi } = useI18n();
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(50);
  useEffect(() => setLimit(50), [query]);
  const fallbackTitle = bi("Untitled chat", "未命名会话");
  const titleOf = (entry: MessageBookmark) =>
    resolveChatTitle({ hostKey: entry.hostId, chatId: entry.chatId, nativeTitle: entry.chatTitle, chatTitles, fallback: fallbackTitle });
  const search = query.trim().toLocaleLowerCase();
  const shown = bookmarks.filter((entry) => !search || `${titleOf(entry)} ${entry.role === "user" ? bi("You", "你") : botName}`.toLocaleLowerCase().includes(search));
  return <Modal title={bi("Saved messages · {bot}", "收藏的消息 · {bot}", { bot: botName })} open onOpenChange={(open) => !open && onClose()}>
    <Modal.Content>
      <SettingsSection title={bi("Saved messages", "收藏的消息")} info={bi("Bookmarks open the original message in its chat. They sync with this host and stay out of bot and team exports.", "点击书签可定位回原会话消息。书签仅在当前宿主同步，不会包含在 Bot 或团队导出文件中。")}>
        <SettingsCard>
          {bookmarks.length ? <SettingsInput label={bi("Find saved chats", "搜索收藏消息")} initialValue={query} onChangeText={setQuery} placeholder={bi("Chat title or author", "会话标题或发送者")} /> : null}
          {!shown.length ? <SettingsRow label={search ? bi("No matches", "无匹配结果") : bi("No saved messages", "暂无收藏消息")} hint={search ? bi("No saved messages match this search.", "没有符合条件的收藏消息。") : bi("Use the bookmark icon beneath a message to save it here.", "点击消息下方的书签图标即可收藏到此处。")} /> : null}
          {shown.slice(0, limit).map((entry) => {
            const resolvedTitle = titleOf(entry);
            return <Fragment key={bookmarkKey(entry)}>
              <SettingsAction label={resolvedTitle} hint={`${entry.role === "user" ? bi("Your message", "你的消息") : bi("{bot}’s reply", "{bot} 的回复", { bot: botName })} · ${entry.messageAt ? new Date(entry.messageAt).toLocaleString() : bi("Message {id}", "消息 {id}", { id: entry.rowKey.slice(1) })}`} actionLabel={bi("Open", "打开")} onPress={() => onOpen(entry)} />
              <SettingsAction label={bi("Bookmark", "书签")} hint={bi("Saved from {title}", "收藏自「{title}」", { title: resolvedTitle })} actionLabel={bi("Remove", "移除")} onPress={() => onRemove(entry)} />
            </Fragment>;
          })}
          {shown.length > limit ? <SettingsAction label={bi("{count} more saved messages", "还有 {count} 条收藏消息", { count: shown.length - limit })} actionLabel={bi("Show more", "展开更多")} onPress={() => setLimit((value) => value + 50)} /> : null}
        </SettingsCard>
      </SettingsSection>
    </Modal.Content>
  </Modal>;
}
