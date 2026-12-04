import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { ensureBotHome, ensureBotsHome, migrateRenamedPluginData } from "./server/bot-home";
import { turnEnded, turnStarted } from "./server/activity";
import { CommandAllowlist } from "./server/commands";
import { MemoryJournal } from "./server/journal";
import { deleteLogDay, listLogDays, listMemory, readLogDay, readMemory } from "./server/memory";
import { systemPrompt } from "./server/prompt";
import { RoutineScheduler } from "./server/scheduler";
import { exportBot, exportTeam, importBot, importTeam } from "./server/share";
import { ackPendingSkillImports, deleteSkill, getImportSkillsJob, importSkills, listPendingSkillImports, migrateBotSkills, readSkill, startImportSkillsJob, writeSkill } from "./server/library";
import { probeMcpServer } from "./server/mcp-probe";
import { mcpSources } from "./server/mcp-sources";
import { McpOAuth } from "./server/mcp-oauth";
import { McpOAuthProxy } from "./server/mcp-oauth-proxy";
import { registerMcpOAuthLifecycle } from "./server/mcp-oauth-lifecycle";
import { mcpOAuthCancelRpc, mcpOAuthDisconnectRpc, mcpOAuthFinishRpc, mcpOAuthStartRpc, mcpOAuthStatusRpc } from "./shared/mcp-oauth";
import { accounts, appTools, catalog, connect, disconnect, removeKey, renameAccount, startLogin, cancelLogin, status as appsStatus } from "./server/composio";
import { BotsHost } from "./server/host";
import { registerInteractions } from "./server/interactions";
import { registerHandoffs } from "./server/handoffs";
import { connectSchedulerHost, createLocalDaemonBridge } from "./server/connection";
import { forkChatWithModel, purgeChatHistoryForHost, setChatModel, setChatThinking } from "./server/session-model";
import { dismissTransferProposal, transferChat } from "./server/transfer";
import { Relay } from "./server/relay";
import { acceptProposal, dismissProposal, getProposal, prepareProposal, registerProposalNotifications } from "./server/proposals";
import { BOT_TOOLS } from "./server/tools";
import { attachGroupOrchestrator } from "./server/tools/group";
import { GroupStore } from "./server/group-store";
import { GroupOrchestrator, registerGroupOrchestrator } from "./server/group-orchestrator";
import { openLocalPath } from "./server/open-local-path";
import {
  groupListRpc,
  groupGetRpc,
  groupCreateRpc,
  groupUpdateRpc,
  groupDeleteRoomRpc,
  groupInviteRpc,
  groupRemoveMemberRpc,
  groupSendRpc,
  groupSetMemberModelRpc,
  groupThreadSteerRpc,
  groupThreadStopRpc,
  groupStopMainTurnRpc,
  groupLoopContinueRpc,
  groupPromoteRpc,
  groupHandoffSummaryRpc,
  groupLibraryPreviewRpc,
} from "./shared/group-room";
import { saveUpload } from "./server/uploads";
import { botSettings, EMPTY_LIBRARY } from "./shared/bot";
import { shellCommand } from "./shared/commands";
import {
  chatTransferRpc,
  transferProposalDismissRpc,
  chatSetModelRpc,
  chatSetThinkingRpc,
  chatForkWithModelRpc,
  chatPurgeHistoryRpc,
  commandAllowRpc,
  commandListRpc,
  commandRemoveRpc,
  ensureBotHomeRpc,
  exportBotRpc,
  exportTeamRpc,
  helloRpc,
  importBotRpc,
  importTeamRpc,
  memoryDeleteRpc,
  memoryJournalRpc,
  memoryListRpc,
  memoryLogDeleteRpc,
  memoryLogRpc,
  memoryReadRpc,
  memoryUndoRpc,
  memoryWriteRpc,
  mountRpc,
  openLocalPathRpc,
  mcpProbeRpc,
  mcpSourcesRpc,
  proposalAcceptRpc,
  proposalDismissRpc,
  proposalGetRpc,
  proposalPrepareRpc,
  appsAccountsRpc,
  appsCatalogRpc,
  appsConnectRpc,
  appsDisconnectRpc,
  appsRenameRpc,
  appsToolsRpc,
  appsRemoveKeyRpc,
  appsLoginRpc,
  appsCancelLoginRpc,
  appsStatusRpc,
  routineRunNowRpc,
  routineCancelRunRpc,
  routineStatusRpc,
  routineWebhookRpc,
  skillDeleteRpc,
  skillImportRpc,
  skillImportStartRpc,
  skillImportPendingRpc,
  skillImportAckRpc,
  skillImportStatusRpc,
  skillReadRpc,
  skillWriteRpc,
  systemPromptRpc,
  uploadRpc,
} from "./shared/rpc";

export default function contribute(server: PluginServerContext) {
  try {
    migrateRenamedPluginData();
  } catch (error) {
    console.error("paseo-bots: couldn't move the data of the old paseo-bot plugin", error);
  }
  // Moves the old folder if needed and writes the Bots project icon.
  void ensureBotsHome()
    .then(migrateBotSkills)
    .catch((error: unknown) => console.error("paseo-bots: couldn't prepare the Bots folder", error));
  const settings = server.registerSettings(botSettings);
  const library = async () => {
    const state = await settings.read();
    return state.status === "ready" ? (state.values.library ?? EMPTY_LIBRARY) : EMPTY_LIBRARY;
  };
  const host = new BotsHost(settings);
  const stopInteractions = registerInteractions(server, host);
  const stopHandoffs = registerHandoffs(server, host);
  const stopProposalNotifications = registerProposalNotifications(server, host);
  const disconnectSchedulerHost = connectSchedulerHost(host);
  const localDaemonBridge = createLocalDaemonBridge();
  // Bots' tools and connected apps go through this relay; it reads the saved settings on every call.
  const relay = new Relay(host, BOT_TOOLS);
  const groupStore = new GroupStore();
  const groups = new GroupOrchestrator(host, relay, groupStore, undefined, localDaemonBridge);
  const detachGroups = attachGroupOrchestrator(host, groups);
  const stopGroups = registerGroupOrchestrator(server, host, groups);
  const oauth = new McpOAuth(host, () => relay.start());
  const oauthProxy = new McpOAuthProxy(host, relay, oauth);
  registerMcpOAuthLifecycle(server, host, oauthProxy);
  void relay.start().catch((error: unknown) => console.error("paseo-bots: couldn't start the relay", error));
  const scheduler = new RoutineScheduler(host, relay);
  const journal = new MemoryJournal();
  const commands = new CommandAllowlist();
  // Every handler and hook receives the plugin's Paseo API; features that start chats need it.
  const attach = ({ paseo }: PluginHandlerContext) => host.attach(paseo);

  // 群聊 RPC 与其他会话功能一致，先绑定本次请求的 Paseo API。
  server.handle(groupListRpc, (input, context) => {
    attach(context);
    return groups.list(input);
  });
  server.handle(groupGetRpc, (input, context) => {
    attach(context);
    return groups.get(input);
  });
  server.handle(groupCreateRpc, (input, context) => {
    attach(context);
    return groups.create(input);
  });
  server.handle(groupUpdateRpc, (input, context) => {
    attach(context);
    return groups.update(input);
  });
  server.handle(groupDeleteRoomRpc, async ({ roomId }, context) => {
    attach(context);
    await groups.deleteRoom(roomId);
    return { ok: true as const, roomId };
  });
  server.handle(groupInviteRpc, (input, context) => {
    attach(context);
    return groups.invite(input);
  });
  server.handle(groupRemoveMemberRpc, (input, context) => {
    attach(context);
    return groups.removeMember(input);
  });
  server.handle(groupSendRpc, (input, context) => {
    attach(context);
    return groups.send(input);
  });
  server.handle(groupSetMemberModelRpc, (input, context) => {
    attach(context);
    return groups.setMemberModel(input);
  });
  server.handle(groupThreadSteerRpc, (input, context) => {
    attach(context);
    return groups.threadSteer(input);
  });
  server.handle(groupThreadStopRpc, (input, context) => {
    attach(context);
    return groups.threadStop(input);
  });
  server.handle(groupStopMainTurnRpc, (input, context) => {
    attach(context);
    return groups.stopMainTurn(input);
  });
  server.handle(groupLoopContinueRpc, (input, context) => {
    attach(context);
    return groups.loopContinue(input);
  });
  server.handle(groupPromoteRpc, (input, context) => {
    attach(context);
    return groups.promote(input);
  });
  server.handle(groupHandoffSummaryRpc, (input, context) => {
    attach(context);
    return groups.handoffSummary(input);
  });
  server.handle(groupLibraryPreviewRpc, (input, context) => {
    attach(context);
    return groups.libraryPreview(input);
  });

  server.handle(openLocalPathRpc, ({ path }) => openLocalPath(path));

  server.handle(helloRpc, (_input, context) => {
    attach(context);
    return { scheduler: scheduler.running };
  });
  server.handle(chatSetModelRpc, (input, context) => {
    attach(context);
    return setChatModel(host, localDaemonBridge, input);
  });
  server.handle(chatSetThinkingRpc, (input, context) => {
    attach(context);
    return setChatThinking(host, localDaemonBridge, input);
  });
  server.handle(chatForkWithModelRpc, (input, context) => {
    attach(context);
    return forkChatWithModel(host, relay, localDaemonBridge, input);
  });
  server.handle(chatPurgeHistoryRpc, (input, context) => {
    attach(context);
    return purgeChatHistoryForHost(host, input);
  });
  server.handle(chatTransferRpc, (input, context) => {
    attach(context);
    return transferChat(host, relay, input);
  });
  server.handle(transferProposalDismissRpc, (input, context) => {
    attach(context);
    return dismissTransferProposal(host, input);
  });
  server.handle(ensureBotHomeRpc, (input, context) => {
    attach(context);
    return ensureBotHome(input);
  });
  server.handle(systemPromptRpc, async (input, context) => systemPrompt(input, await library(), context.paseo, await host.values()));
  server.handle(memoryListRpc, ({ botId }) => listMemory(botId));
  server.handle(memoryReadRpc, ({ botId, name }) => readMemory(botId, name));
  server.handle(memoryWriteRpc, async ({ botId, name, text, expectedRevision }) => {
    await journal.write(botId, name, text, "app", expectedRevision);
    return { ok: true };
  });
  server.handle(memoryDeleteRpc, async ({ botId, name, expectedRevision }) => {
    await journal.write(botId, name, null, "app", expectedRevision);
    return { ok: true };
  });
  server.handle(memoryJournalRpc, async ({ botId }) => ({
    entries: (await journal.list(botId)).map(({ before, ...entry }) => ({ ...entry, canUndo: entry.kind === "created" || before !== null })),
  }));
  server.handle(memoryUndoRpc, async ({ botId, id }) => {
    await journal.undo(botId, id);
    return { ok: true };
  });
  server.handle(memoryLogRpc, async ({ botId, day }) => ({ ...(await listLogDays(botId)), text: day ? (await readLogDay(botId, day)).text : null }));
  server.handle(memoryLogDeleteRpc, ({ botId, day }) => deleteLogDay(botId, day));
  server.handle(skillImportRpc, importSkills);
  server.handle(skillImportStartRpc, startImportSkillsJob);
  server.handle(skillImportStatusRpc, getImportSkillsJob);
  server.handle(skillImportPendingRpc, listPendingSkillImports);
  server.handle(skillImportAckRpc, ackPendingSkillImports);
  server.handle(skillReadRpc, readSkill);
  server.handle(skillWriteRpc, writeSkill);
  server.handle(skillDeleteRpc, deleteSkill);
  server.handle(mcpProbeRpc, async ({ config, serverId }) => {
    if (config.type === "stdio" || !config.oauth) return probeMcpServer({ config });
    if (!serverId) return { ok: false as const, error: "Save this OAuth server before testing it." };
    const saved = await oauth.server(serverId);
    if (JSON.stringify(saved.config) !== JSON.stringify(config)) return { ok: false as const, error: "The connection changed. Wait for it to save before testing." };
    return probeMcpServer({ config: await oauthProxy.mount(serverId, "probe", "probe") });
  });
  server.handle(mcpOAuthStatusRpc, ({ serverId }) => oauth.status(serverId));
  server.handle(mcpOAuthStartRpc, ({ serverId, ...input }) => oauth.start(serverId, input));
  server.handle(mcpOAuthFinishRpc, ({ serverId, callbackUrl }) => oauth.finish(serverId, callbackUrl));
  server.handle(mcpOAuthCancelRpc, ({ serverId }) => oauth.cancel(serverId));
  server.handle(mcpOAuthDisconnectRpc, ({ serverId }) => oauth.disconnect(serverId));
  server.handle(mcpSourcesRpc, () => mcpSources());
  server.handle(appsStatusRpc, () => appsStatus());
  server.handle(appsLoginRpc, () => startLogin());
  server.handle(appsCancelLoginRpc, () => cancelLogin());
  server.handle(appsRemoveKeyRpc, () => removeKey());
  server.handle(appsCatalogRpc, () => catalog());
  server.handle(appsAccountsRpc, accounts);
  server.handle(appsConnectRpc, connect);
  server.handle(appsDisconnectRpc, disconnect);
  server.handle(appsRenameRpc, renameAccount);
  server.handle(appsToolsRpc, appTools);
  server.handle(mountRpc, async ({ botId, agentId }) => {
    const bot = await host.bot(botId);
    return { tools: await relay.mountTools(botId, agentId), apps: bot?.apps.length ? await relay.mountApps(botId) : null };
  });
  server.handle(proposalGetRpc, async ({ id }) => ({ proposal: await getProposal(id) }));
  server.handle(proposalPrepareRpc, ({ id, receiptIds }) => prepareProposal(id, receiptIds));
  server.handle(proposalAcceptRpc, ({ id }, context) => { attach(context); return acceptProposal(id, host); });
  server.handle(proposalDismissRpc, async ({ id }, context) => { attach(context); return { proposal: await dismissProposal(id, host) }; });
  server.handle(routineStatusRpc, (_input, context) => {
    attach(context);
    return scheduler.status();
  });
  server.handle(routineRunNowRpc, ({ botId, routineId }, context) => {
    attach(context);
    return scheduler.runNow(botId, routineId);
  });
  server.handle(routineCancelRunRpc, ({ botId, routineId, runId }, context) => {
    attach(context);
    return scheduler.cancelRun(botId, routineId, runId);
  });
  server.handle(routineWebhookRpc, ({ routineId, rotate }) => scheduler.webhookUrl(routineId, rotate));
  server.handle(commandListRpc, async ({ botId }) => ({ rules: await commands.list(botId) }));
  server.handle(commandAllowRpc, async ({ botId, command, cwd }) => ({ rule: await commands.add(botId, command, cwd) }));
  server.handle(commandRemoveRpc, async ({ botId, id }) => ({ ok: await commands.remove(botId, id) }));
  server.handle(exportBotRpc, async (input) => exportBot(input, await library()));
  server.handle(importBotRpc, importBot);
  server.handle(exportTeamRpc, async (input) => exportTeam(input, await library()));
  server.handle(importTeamRpc, importTeam);
  server.handle(uploadRpc, saveUpload);
  server.addHook("agent.turn.before", async (event, context) => {
    host.attach(context.paseo);
    await turnStarted(host, journal, event).catch((error: unknown) => console.error("paseo-bots: couldn't check memory before a turn", error));
  });
  // A bot's saved commands (exact command, exact folder) are approved here instead of asking.
  server.addHook("agent.permission.before", async ({ agent, request }, context) => {
    host.attach(context.paseo);
    const shell = shellCommand(request, agent.cwd);
    if (!shell) return;
    const chat = await host.chatOf(agent.id);
    if (!chat || !(await commands.matches(chat.botId, shell.command, shell.cwd))) return;
    await context.paseo.agents
      .ref(agent.id)
      .respondToPermission({ requestId: request.id, response: { behavior: "allow" } })
      .catch((error: unknown) => console.error("paseo-bots: couldn't approve an allowed command", error));
  });
  server.addHook("agent.turn.after", async (event, context) => {
    host.attach(context.paseo);
    await turnEnded(host, journal, scheduler, event).catch((error: unknown) => console.error("paseo-bots: couldn't record a turn", error));
  });

  return async () => {
    detachGroups();
    await stopGroups();
    oauthProxy.stop();
    await oauth.stop();
    cancelLogin();
    stopInteractions();
    await stopHandoffs();
    await stopProposalNotifications();
    await scheduler.stop();
    await disconnectSchedulerHost();
    relay.stop();
    await localDaemonBridge.close();
  };
}
