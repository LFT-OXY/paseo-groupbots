import {it,expect,vi,afterEach,beforeEach} from 'vitest';
import {createElement,type PropsWithChildren,type ComponentProps} from 'react';
import {act,create,type ReactTestRenderer} from 'react-test-renderer';
import {DEFAULT_BOT_LIST_UI} from '../shared/bot';
import {BotsSurface} from '../client/BotsSurface';
import {getLastActiveView} from '../client/lib/view-memory';
import type {DraftStorage} from '../client/device-store';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';


import {makeBot} from './helpers';
import {composerDraftKey} from '../client/chat/composer/logic';
import {isChatSendBlocked} from '../client/chat/composer/deletion';
import {isChatDeletionPending,latestDeletedChatKeys,getPendingChatDeletions} from '../client/lib/delete-chat';
const bot=makeBot({id:'bot-r2',cwd:'/test'});
let activeBot=bot;
const archived=vi.fn(async()=>{});
const purge=vi.fn(async(_input:unknown)=>({ok:true,skipped:false}));
const commit=vi.fn(async(_update:unknown)=>true);
const setMetadata=vi.fn(async()=>{});
const drafts={set:vi.fn(),clearQueuedMessages:vi.fn()};
const navigation={openAgent:vi.fn(),openWorkspace:vi.fn()};
let params:Record<string,string>={};let direct=false;
const keys:string[]=[];
const client=new QueryClient({defaultOptions:{queries:{retry:false}}});
let reload: Promise<unknown>|undefined;
let storageError=false;
const m=vi.hoisted(()=>({data:[] as {id:string}[],error:false,items:new Map<string,string>(),host:{key:'host',isLocal:true,online:true,api:{agents:{ref:()=>({archive:archived,setMetadata,refresh:async()=>({agent:{pendingPermissions:[],status:'idle'}})})}}},store:{} as Partial<DraftStorage>}));
vi.mock('react-native',()=>({Platform:{OS:'web'},ActivityIndicator:'ActivityIndicator',View:'View',Pressable:'Pressable',Text:'Text',StyleSheet:{create:<T,>(x:T)=>x},TextInput:'Input',Dimensions:{get:()=>({width:1000,height:600})}}));
vi.mock('@getpaseo/plugin/client',()=>({useRpc:(r:{name:string})=>async(input:unknown)=>{if(r.name==='bots.groups.list'){if(m.error)throw Error('暂时离线');const result=reload;reload=undefined;return result??{rooms:m.data};} if(r.name==='bots.chat.purge-history') return purge(input);return {snapshot:null};}}));
vi.mock('@getpaseo/plugin/client/ui',()=>({Icon:'Icon',useToast:()=>({error:vi.fn()}),SettingsCard:'Card',SettingsAction:'Action'}));
vi.mock('../client/Avatar',()=>({AvatarTheme:({children}:PropsWithChildren)=>children}));
vi.mock('../client/BotDialogs',()=>({}));vi.mock('../client/BotSidebar',()=>({BotSidebar:'Classic'}));vi.mock('../client/ChatPane',()=>({ChatPane:'ChatPane'}));
vi.mock('../client/data',()=>({useBotHost:()=>m.host,useChatInvalidation:()=>{},useHostResolver:()=> (id?:string|null)=>id==='remote-B'?{...m.host,key:'remote-B',isLocal:false}:m.host,useProviders:()=>({}),useDeletedChatKeys:()=>()=>keys}));
vi.mock('../client/library/LibraryView',()=>({}));vi.mock('../client/Splash',()=>({Splash:'Splash'}));
vi.mock('../client/teams/TeamMap',()=>({}));vi.mock('../client/teams/TeamSheet',()=>({}));vi.mock('../client/teams/TeamFileDialog',()=>({}));vi.mock('../client/teams/TeamTabs',()=>({}));
vi.mock('../client/ui/Columns',()=>({ResizeHandle:'ResizeHandle'}));vi.mock('../client/web',()=>({hasTouchScreen:()=>false}));
vi.mock('../client/native',()=>({nativeTokens:()=>({}),errorText:String,confirmDialog:async()=>true}));vi.mock('../client/ui/Menu',()=>({useMenu:()=>({}),MenuProvider:({children}:PropsWithChildren)=>children}));vi.mock('../client/ui/Tooltip',()=>({useTooltipTheme:()=>{}}));vi.mock('../client/keyboard',()=>({homeIndicatorInset:()=>0,useKeyboardHeight:()=>0}));vi.mock('../client/panel/BotPanel',()=>({botSectionTitle:()=>null}));
vi.mock('../client/useBotSettings',()=>({useBotSettings:()=>{const s={status:'ready',values:{bots:direct?[activeBot]:[],groups:[],ui:{...DEFAULT_BOT_LIST_UI,workspaceMode:'stream',openChatsInPaseo:direct,deletedChatKeys:keys}}};return {settings:s,latest:{current:s},commit};}}));
vi.mock('../client/useChat',()=>({useChat:()=>({agent:null,entries:[],loading:false})}));vi.mock('../client/typography',()=>({useTypeScale:()=>1,ui:(v:number)=>v}));vi.mock('../client/useSurfaceVisibility',()=>({useSurfaceVisibility:()=>({ref:null,visible:true})}));
vi.mock('../client/chat/composer/drafts',()=>({useDraftStore:()=>drafts,clearQueuedMessages:()=>drafts.clearQueuedMessages()}));vi.mock('../client/i18n',()=>({setI18nHostScope:()=>{},syncLanguagePreference:()=>{},useI18n:()=>({bi:(s:string)=>s,t:(s:string)=>s})}));
vi.mock('../client/group/StreamSidebar',()=>({StreamSidebar:'StreamSidebar'}));vi.mock('../client/group/GroupChatPane',()=>({GroupChatPane:'GroupChatPane'}));vi.mock('../client/group/TalentDirectoryView',()=>({}));
vi.mock('../client/chat/composer/storage',()=>({useDeviceStorage:()=>m.store}));vi.mock('../client/Markdown',()=>({MarkdownHostProvider:({children}:PropsWithChildren)=>children}));vi.mock('../client/group/GroupDialogs',()=>({CreateGroupDialog:'CreateGroupDialog'}));
let page:ReactTestRenderer;const mount=async(id:string,compact=false)=>{
 m.store={readItem:async(k:string)=>{if(storageError)throw Error('设备存储加载超时');return m.items.get(k)??null;}, readItemSync:(k:string)=>storageError?null:m.items.get(k)??null,writeItem:async(k:string,v:string)=>{m.items.set(k,v);},subscribe:()=>()=>{}};
 const colors=new Proxy({} as ComponentProps<typeof BotsSurface>['theme']['colors'],{get:()=>'CanvasText'}); // 测试不依赖渲染色值。
 await act(async()=>{page=create(createElement(QueryClientProvider,{client},createElement(BotsSurface,{theme:{colors},params,navigation,layout:{platform:'web',compact},host:{id,label:id}})));});
};afterEach(async()=>{if(page)await act(async()=>page.unmount());m.items.clear();m.error=false;m.data=[];reload=undefined;storageError=false;client.clear();direct=false;keys.length=0;params={};navigation.openAgent.mockClear();archived.mockClear();});
beforeEach(()=>{commit.mockReset().mockResolvedValue(true);purge.mockReset().mockResolvedValue({ok:true,skipped:false});drafts.set.mockClear();drafts.clearQueuedMessages.mockClear();m.host.key='host';activeBot=bot;});


const retryLabels = (label: string) => page.root.findAll(n => n.type === ('Text' as never) && n.props.children === label);
const removeChat = async (chatId: string) => {
 await act(async () => page.root.findByType('StreamSidebar' as never).props.onDeleteChat(activeBot, {id: chatId, title: '待处理'}));
};
const retry = async (label: string) => {
 const buttons = retryLabels(label);
 expect(buttons).toHaveLength(1);
 await act(async () => { buttons[0].parent!.props.onPress(); });
 await vi.waitFor(() => expect(getPendingChatDeletions('host')).toEqual([]));
};
it('R2-D0：远程 B 的同 ID 会话删除绝不 purge 本机 A', async () => {
 direct=true; activeBot=makeBot({id:'bot-remote',hostId:'remote-B',cwd:'/test'});
 await mount('host'); await removeChat('collision-id');
 expect(archived).toHaveBeenCalledTimes(1);
 expect(commit).toHaveBeenCalledTimes(1);
 expect(purge).not.toHaveBeenCalled();
 const update = commit.mock.calls[0][0] as (v: any) => any;
 const next=update({ui:DEFAULT_BOT_LIST_UI,bookmarks:[]});
 expect(next.ui.deletedChatKeys).toContain('remote-B:collision-id');
 expect(next.ui.deletedChatKeys).not.toContain('host:collision-id');
 expect(getPendingChatDeletions('remote-B')).toEqual([]);
});
it('R2-D0：远程保存失败的重试也绝不调用本机 purge', async () => {
 direct=true;activeBot=makeBot({id:'bot-remote-retry',hostId:'remote-B',cwd:'/test'});
 commit.mockResolvedValueOnce(false);await mount('host');await removeChat('remote-retry');
 expect(getPendingChatDeletions('remote-B')).toEqual([expect.objectContaining({needsSave:true,needsPurge:false})]);
 await act(async()=>page.unmount());await mount('host');
 const button=retryLabels('重试保存删除记录')[0];
 await act(async()=>button.parent!.props.onPress());
 await vi.waitFor(()=>expect(getPendingChatDeletions('remote-B')).toEqual([]));
 expect(archived).toHaveBeenCalledTimes(1);expect(commit).toHaveBeenCalledTimes(2);expect(purge).not.toHaveBeenCalled();
});
it('R2-D1：其他宿主的同 ID 墓碑不阻断正确宿主的原生导航', async () => {
 direct=true;activeBot=makeBot({id:'bot-remote-open',hostId:'remote-B',cwd:'/test'});
 keys.push('host:collision-open');params={botId:activeBot.id,chatId:'collision-open',handoff:'1'};
 await mount('host');
 expect(navigation.openAgent).toHaveBeenCalledExactlyOnceWith({agentId:'collision-open',serverId:'remote-B'});
});
it('R2-D0：同宿主 purge 必须传入准确的 chatId、botId 与 hostId', async () => {
 direct=true; await mount('host'); await removeChat('local-id');
 expect(purge).toHaveBeenCalledExactlyOnceWith({chatId:'local-id',botId:bot.id,hostId:'host'});
 expect(archived).toHaveBeenCalledTimes(1);
 expect(commit).toHaveBeenCalledTimes(1);
 expect(drafts.set).toHaveBeenCalledWith(composerDraftKey('host',bot.id,'local-id'), null);
 expect(drafts.clearQueuedMessages).toHaveBeenCalled();
});
it('R2-D1：墓碑旧交接卡不会原生导航或恢复已删除会话', async () => {
 direct=true;keys.push('host:chat-old');params={botId:bot.id,chatId:'chat-old',handoff:'1'};
 await mount('host');
 expect(navigation.openAgent).not.toHaveBeenCalled();
 expect(page.root.findAllByType('ChatPane' as never)).toHaveLength(0);
});
it('R2-D2：保存失败后重挂仍可重试，只重试保存、不二次 archive 或 purge', async () => {
 direct=true;commit.mockResolvedValueOnce(false);await mount('host');await removeChat('save-failure');
 expect(archived).toHaveBeenCalledTimes(1);expect(purge).toHaveBeenCalledTimes(1);
 expect(isChatDeletionPending('host','save-failure')).toBe(true);
 expect(isChatSendBlocked(composerDraftKey('host',bot.id,'save-failure'))).toBe(true);
 expect(getPendingChatDeletions('host')).toEqual([expect.objectContaining({botId:bot.id,chatId:'save-failure',needsSave:true,needsPurge:false})]);
 expect(retryLabels('重试保存删除记录')).toHaveLength(1);
 await act(async()=>page.unmount());await mount('host');
 expect(latestDeletedChatKeys([])).toContain('host:save-failure');
 await retry('重试保存删除记录');
 expect(archived).toHaveBeenCalledTimes(1);expect(purge).toHaveBeenCalledTimes(1);expect(commit).toHaveBeenCalledTimes(2);
 expect(retryLabels('重试保存删除记录')).toHaveLength(0);
});
it('R2-D3：purge 失败、保存成功后保留清理按钮，重挂只重试清理', async () => {
 direct=true;purge.mockRejectedValueOnce(Error('清理失败'));await mount('host');await removeChat('purge-failure');
 expect(archived).toHaveBeenCalledTimes(1);expect(commit).toHaveBeenCalledTimes(1);
 expect(getPendingChatDeletions('host')).toEqual([expect.objectContaining({chatId:'purge-failure',needsSave:false,needsPurge:true})]);
 expect(retryLabels('重试清理历史记录')).toHaveLength(1);
 expect(retryLabels('重试保存删除记录')).toHaveLength(0);
 await act(async()=>page.unmount());await mount('host');await retry('重试清理历史记录');
 expect(archived).toHaveBeenCalledTimes(1);expect(commit).toHaveBeenCalledTimes(1);
 expect(purge).toHaveBeenCalledTimes(2);
 expect(purge).toHaveBeenLastCalledWith({chatId:'purge-failure',botId:bot.id,hostId:'host'});
 expect(retryLabels('重试清理历史记录')).toHaveLength(0);
});
it('R3-D3：同宿主 skipped 回执保留清理按钮，直到确认清理成功且不二次归档', async () => {
 direct=true;
 purge.mockResolvedValueOnce({ok:true,skipped:true}).mockResolvedValueOnce({ok:true,skipped:true}).mockResolvedValueOnce({ok:true,skipped:false});
 await mount('host');await removeChat('purge-skipped');
 expect(retryLabels('重试清理历史记录')).toHaveLength(1);
 expect(getPendingChatDeletions('host')).toEqual([expect.objectContaining({chatId:'purge-skipped',needsPurge:true,needsSave:false})]);
 await act(async()=>retryLabels('重试清理历史记录')[0].parent!.props.onPress());
 expect(retryLabels('重试清理历史记录')).toHaveLength(1);
 await retry('重试清理历史记录');
 expect(archived).toHaveBeenCalledTimes(1);expect(commit).toHaveBeenCalledTimes(1);expect(purge).toHaveBeenCalledTimes(3);
});
it('P2：compact 无显式目标不会抹去桌面视图记忆',async()=>{
 const id='compact';const key='@paseo-bots:view-memory:'+id+':last';const saved={kind:'group',roomId:'room-old'};
 m.items.set(key,JSON.stringify(saved));await mount(id,true);
 expect(JSON.parse(m.items.get(key)!)).toEqual(saved);
 expect(page.root.findByType('StreamSidebar' as never).props.activeGroupRoomId).toBeNull();
});
it('P2：读取超时的首次空渲染不会覆盖已有视图',async()=>{
 const id='timeout';const key='@paseo-bots:view-memory:'+id+':last';const saved={kind:'group',roomId:'room-old'};
 m.items.set(key,JSON.stringify(saved));storageError=true;await mount(id);
 expect(JSON.parse(m.items.get(key)!)).toEqual(saved);
});
it('P2：群列表首次离线不会清掉已恢复的持久化视图',async()=>{
 const id='offline';const saved={kind:'group',roomId:'room-previous'};
 m.items.set('@paseo-bots:view-memory:'+id+':last',JSON.stringify(saved));m.error=true;await mount(id);
 expect(getLastActiveView(id)).toEqual(saved);
});
