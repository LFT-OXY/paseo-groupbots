import {afterEach, expect, it, vi} from 'vitest';
import type {DeviceSettingsSnapshot} from '../client/device-store';
import type {DeviceStorageValues} from '../shared/device-storage';

afterEach(() => vi.restoreAllMocks());

// 存储快照跨模块重载保留，但 DeviceStore 与删除队列均重新创建。
async function device(initial: DeviceStorageValues = {items: {}}) {
 const {DeviceStore} = await import('../client/device-store');
 let persisted = structuredClone(initial);
 const save = vi.fn(async (values: DeviceStorageValues) => { persisted = structuredClone(values); return true; });
 const store = new DeviceStore();
 const snapshot: DeviceSettingsSnapshot = {status:'ready', revision:'r1', values:structuredClone(initial), save, reload:vi.fn(async()=>{})};
 store.update(snapshot);
 return {store,save,snapshot:()=>structuredClone(persisted)};
}

it.each([
 {name:'保存失败',failSave:true,failPurge:false,needsSave:true,needsPurge:false},
 {name:'清理失败',failSave:false,failPurge:true,needsSave:false,needsPurge:true},
 {name:'两阶段均失败',failSave:true,failPurge:true,needsSave:true,needsPurge:true},
])('冷模块 + DeviceStore：$name 仅重试未完成阶段',async scenario=>{
 vi.resetModules();
 const first = await import('../client/lib/delete-chat');
 const disk = await device();
 const listener = vi.fn();const unsubscribe=first.subscribeChatDeletions(listener);
 await first.bindChatDeletionStorage('host-A',disk.store);
 const archive = vi.fn(async()=>{});
 const purge = vi.fn(async()=>{if(scenario.failPurge)throw Error('清理失败');return {ok:true,skipped:false};});
 const save = vi.fn(async()=>!scenario.failSave);
 await expect(first.archiveAndPersistDeletedChat({hostKey:'host-A',botId:'bot-A',chatId:'chat-1',title:'待处理',archive,purge,save})).rejects.toThrow();
 const pending={hostKey:'host-A',botId:'bot-A',chatId:'chat-1',title:'待处理',needsSave:scenario.needsSave,needsPurge:scenario.needsPurge};
 expect(first.getPendingChatDeletions('host-A')).toEqual([pending]);
 expect(first.getPendingChatDeletions('host-B')).toEqual([]);
 expect(first.latestDeletedChatKeys([])).toContain('host-A:chat-1');
 expect(()=>first.assertChatNotDeleted('host-A','chat-1')).toThrow();
 expect(listener).toHaveBeenCalled();unsubscribe();
 const persisted=disk.snapshot();
 expect(Object.values(persisted.items).some(item=>item.value.includes('chat-1'))).toBe(true);

 vi.resetModules();
 const cold=await import('../client/lib/delete-chat');
 expect(cold.getPendingChatDeletions()).toEqual([]);
 const restored=await device(persisted);
 await cold.bindChatDeletionStorage('host-A',restored.store);
 expect(cold.getPendingChatDeletions('host-A')).toEqual([pending]);
 expect(cold.isChatDeletionPending('host-A','chat-1')).toBe(true);
 expect(()=>cold.assertChatNotDeleted('host-A','chat-1')).toThrow();
 const retryArchive=vi.fn(async()=>{}),retryPurge=vi.fn(async()=>({ok:true,skipped:false})),retrySave=vi.fn(async()=>true);
 await cold.archiveAndPersistDeletedChat({hostKey:'host-A',botId:'bot-A',chatId:'chat-1',archive:retryArchive,purge:retryPurge,save:retrySave});
 expect(archive).toHaveBeenCalledTimes(1);expect(purge).toHaveBeenCalledTimes(1);expect(save).toHaveBeenCalledTimes(1);
 expect(retryArchive).not.toHaveBeenCalled();
 expect(retryPurge).toHaveBeenCalledTimes(Number(scenario.needsPurge));
 expect(retrySave).toHaveBeenCalledTimes(Number(scenario.needsSave));
 expect(cold.getPendingChatDeletions()).toEqual([]);
 expect(cold.isChatDeletionPending('host-A','chat-1')).toBe(false);

 vi.resetModules();
 const completed=await import('../client/lib/delete-chat');
 await completed.bindChatDeletionStorage('host-A',(await device(restored.snapshot())).store);
 expect(completed.getPendingChatDeletions()).toEqual([]);
 expect(completed.latestDeletedChatKeys([])).not.toContain('host-A:chat-1');
});

it('远程删除显式跳过 purge，保存失败冷恢复后也不得补跑 purge',async()=>{
 vi.resetModules();const mod=await import('../client/lib/delete-chat');const disk=await device();
 await mod.bindChatDeletionStorage('remote-B',disk.store);
 const archive=vi.fn(async()=>{}),purge=vi.fn(async()=>{}),save=vi.fn(async()=>false);
 await expect(mod.archiveAndPersistDeletedChat({hostKey:'remote-B',botId:'bot-B',chatId:'collision',needsPurge:false,archive,purge,save})).rejects.toThrow();
 expect(purge).not.toHaveBeenCalled();
 expect(mod.getPendingChatDeletions('remote-B')).toEqual([expect.objectContaining({needsSave:true,needsPurge:false})]);
 vi.resetModules();const cold=await import('../client/lib/delete-chat');
 await cold.bindChatDeletionStorage('remote-B',(await device(disk.snapshot())).store);
 const retryArchive=vi.fn(async()=>{}),retrySave=vi.fn(async()=>true);
 await cold.archiveAndPersistDeletedChat({hostKey:'remote-B',botId:'bot-B',chatId:'collision',needsPurge:false,archive:retryArchive,purge,save:retrySave});
 expect(archive).toHaveBeenCalledTimes(1);expect(retryArchive).not.toHaveBeenCalled();
 expect(purge).not.toHaveBeenCalled();expect(retrySave).toHaveBeenCalledTimes(1);
 expect(cold.getPendingChatDeletions()).toEqual([]);
});

it('archive 失败不创建墓碑、不执行后续阶段，重试才重新 archive',async()=>{
 vi.resetModules();const mod=await import('../client/lib/delete-chat');
 const archive=vi.fn<()=>Promise<void>>().mockRejectedValueOnce(Error('归档失败')).mockResolvedValue(undefined);
 const purge=vi.fn(async()=>({ok:true,skipped:false})),save=vi.fn(async()=>true);
 const input={hostKey:'host-A',botId:'bot-A',chatId:'archive-failure',archive,purge,save};
 await expect(mod.archiveAndPersistDeletedChat(input)).rejects.toThrow('归档失败');
 expect(mod.getPendingChatDeletions()).toEqual([]);expect(purge).not.toHaveBeenCalled();expect(save).not.toHaveBeenCalled();
 await mod.archiveAndPersistDeletedChat(input);
 expect(archive).toHaveBeenCalledTimes(2);expect(purge).toHaveBeenCalledTimes(1);expect(save).toHaveBeenCalledTimes(1);
});
