import { useSyncExternalStore } from "react";
import type { ComposerAttachment } from "../../shared/attachments";

export interface GroupDraft {
  text: string;
  mentions: string[];
  attachments: ComposerAttachment[];
  sending: boolean;
  menuOpen: boolean;
}

export function groupDraftKey(hostId: string, roomId: string): string {
  return JSON.stringify([hostId, roomId]);
}

/** 草稿与请求状态按宿主和群隔离；晚到失败仅恢复原群，且不覆盖发送后新输入与新附件。 */
export class GroupDraftStore {
  private drafts = new Map<string, GroupDraft>();
  private generations = new Map<string, number>();
  private listeners = new Set<() => void>();
  private empty: GroupDraft = { text: "", mentions: [], attachments: [], sending: false, menuOpen: false };
  read = (key: string): GroupDraft => this.drafts.get(key) ?? this.empty;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  patch(key: string, patch: Partial<GroupDraft>) {
    this.drafts.set(key, { ...this.read(key), ...patch });
    this.listeners.forEach((listener) => listener());
  }
  delete(key: string) {
    this.generations.set(key, (this.generations.get(key) ?? 0) + 1);
    this.drafts.delete(key);
    this.listeners.forEach((listener) => listener());
  }
  async send(key: string, dispatch: (draft: GroupDraft) => Promise<void>): Promise<void> {
    const sent = this.read(key);
    const generation = this.generations.get(key) ?? 0;
    if (sent.sending || (!sent.text.trim() && sent.attachments.length === 0)) return;
    this.patch(key, { text: "", mentions: [], attachments: [], menuOpen: false, sending: true });
    try {
      await dispatch(sent);
    } catch (error) {
      if ((this.generations.get(key) ?? 0) !== generation) throw error;
      const next = this.read(key);
      const sentIds = new Set(sent.attachments.map((att) => att.id));
      const mergedText = !next.text.trim()
        ? sent.text
        : !sent.text.trim()
          ? next.text
          : `${sent.text}\n${next.text}`;
      this.patch(key, {
        text: mergedText,
        mentions: [...new Set([...sent.mentions, ...next.mentions])],
        attachments: [...sent.attachments, ...next.attachments.filter((att) => !sentIds.has(att.id))],
      });
      throw error;
    } finally {
      if ((this.generations.get(key) ?? 0) === generation) this.patch(key, { sending: false });
    }
  }
}

export const groupDrafts = new GroupDraftStore();
export function useGroupDraft(key: string) {
  return useSyncExternalStore(groupDrafts.subscribe, () => groupDrafts.read(key), () => groupDrafts.read(key));
}
