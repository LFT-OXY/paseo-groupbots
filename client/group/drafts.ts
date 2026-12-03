import { useSyncExternalStore } from "react";

export interface GroupDraft {
  text: string;
  mentions: string[];
  sending: boolean;
  menuOpen: boolean;
}

export function groupDraftKey(hostId: string, roomId: string): string {
  return JSON.stringify([hostId, roomId]);
}

/** 草稿与请求状态按宿主和群隔离；晚到失败仅恢复原群，且不覆盖发送后新输入。 */
export class GroupDraftStore {
  private drafts = new Map<string, GroupDraft>();
  private listeners = new Set<() => void>();
  private empty: GroupDraft = { text: "", mentions: [], sending: false, menuOpen: false };
  read = (key: string): GroupDraft => this.drafts.get(key) ?? this.empty;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  patch(key: string, patch: Partial<GroupDraft>) {
    this.drafts.set(key, { ...this.read(key), ...patch });
    this.listeners.forEach((listener) => listener());
  }
  async send(key: string, dispatch: (draft: GroupDraft) => Promise<void>): Promise<void> {
    const sent = this.read(key);
    if (sent.sending || !sent.text.trim()) return;
    this.patch(key, { text: "", mentions: [], menuOpen: false, sending: true });
    try {
      await dispatch(sent);
    } catch (error) {
      const next = this.read(key);
      this.patch(key, {
        text: next.text ? `${sent.text}\n${next.text}` : sent.text,
        mentions: [...new Set([...sent.mentions, ...next.mentions])],
      });
      throw error;
    } finally {
      this.patch(key, { sending: false });
    }
  }
}

export const groupDrafts = new GroupDraftStore();
export function useGroupDraft(key: string) {
  return useSyncExternalStore(groupDrafts.subscribe, () => groupDrafts.read(key), () => groupDrafts.read(key));
}
