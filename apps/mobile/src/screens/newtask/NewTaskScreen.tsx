// New task: pick a project first (step 0), then write the message (step 1). The writing page looks like the Mac: logo and project in the middle, and below it the same input box as inside a task,
// with one row above the box for permission, Worktree, and plan first. Everything that opens is a system menu, and the keyboard stays up (native behavior).
// Projects come from the computer ledger; what is sent is task.new. On tap the round button shows a green check right away and goes straight to this task's conversation page ("happy submit"),
// sending, uploading images, and what to do if it cannot open are all done in opening.ts, and the conversation page draws "Opening".
// When arriving from Today's "Start": the project and the sentence are prefilled, what is sent is daily.action start (with the options chosen on this page), and the computer also records the feedback "did it".
import React, { useEffect, useMemo, useState } from 'react';
import { Image, Keyboard, LayoutAnimation, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Group, GroupHead, Muted, Row } from '../../ui/primitives';
import { Empty, modalTop, Page } from '../../ui/page';
import { BAR_H, TopBar } from '../../ui/TopBar';
import { Sheet } from '../../ui/Sheet';
import { useTheme } from '../../theme/ThemeProvider';
import { sync, useDaily, useSync, computerOf } from '../../sync/store.ts';
import { fileIo } from '../task/fileIo.ts';
import { openNew } from './opening.ts';
import { groupByPc, splitQid } from '../../sync/multi.ts';
import { act } from '../today/handled.ts';
import { folderNameOk, folderPlaces, newFolderRow, newTaskProjectId, projectMenu, projectRows, type ProjectRow } from './model.ts';
import { Chevron, MONO, PcGroupHeader } from '../../ui/kit';
import { BigButton, tone } from '../../ui/buttons';
import { Btn } from '../../ui/btn';
import { well } from '../../ui/gel';
import { offlineTitle, shortProject, whenAt } from '../../ui/fmt.ts';
import { MenuButton } from '../../ui/menu';
import { Glass, haptic, Sym } from '../../ui/native';
import { ModelCorner } from '../task/ModelCorner';
import { modelMenu, pickedModel, pickedTier, tierMenu, type Tier } from '../task/menus.ts';
import { newTaskCorner, newTaskPick, type Effort } from '../task/modelEffort.ts';
import { Toast, useToast } from '../../voice/ui';
import { useModalKbPad } from '../../ui/modalKeyboard.ts';
import { useWriteVoice, WriteField } from '../../ui/WriteField';
import type { Picked } from '../../sync/upload.ts';
import { keepDraft, keptDraft } from './draft.ts';
import { keepTier, startTier } from './lastTier.ts';
import { pcOf } from '../../sync/multi.ts';
import { modeMenu, isMode, offeredModes, startMode, tierFor, type Mode } from '../task/modes.ts';
import { agentChoices, agentChromeOpts, chromeOn, offeredAgents, otherAgents, pickedAgent } from './agents.ts';

export function NewTaskScreen({ navigation, route }: { navigation: any; route: any }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const insets = useSafeAreaInsets();
  const s = useSync();
  const daily = useDaily();
  const fromDaily: { batch_id: string; item_id: string; stable_key: string } | undefined = route?.params?.daily;
  const rows = useMemo(() => (s.ledger ? projectRows(s.ledger) : []), [s.ledger]);
  const [project, setProject] = useState<ProjectRow | null>(null);
  // Half-written drafts that were not sent (draft.ts): not used when arriving from Today's "Start"
  const [draft] = useState(() => (fromDaily ? null : keptDraft()));
  const [text, setText] = useState<string>(route?.params?.text || draft?.text || '');
  const [files, setFiles] = useState<Picked[]>(draft?.files ?? []);
  // New tasks default to the official auto mode (it used to be regular auto); if the user picked another tier themselves, follow the last one
  const [tier, setTier] = useState<Tier>(startTier);
  // Modes follow the five official ones: if the user tapped one, use it; if not, match what was used most recently on the computer, and if the computer has none, Auto
  const [pickedMode, setPickedMode] = useState<Mode | null>(null);
  // Helper and "Use Chrome": what was tapped on this page; null means not tapped (helper unspecified, Chrome off)
  const [pickedAgentName, setPickedAgentName] = useState<string | null>(null);
  const [pickedChrome, setPickedChrome] = useState<boolean | null>(null);
  // Whether the helper card is expanded (tapping "More" expands all in place)
  const [agentsOpen, setAgentsOpen] = useState(false);
  const [branch, setBranch] = useState(true);
  // The official auto mode cannot do "plan first", so it is off and greyed when opened
  const [plan, setPlan] = useState(false);
  // Model and thinking depth choice: what was tapped on this page; null means not tapped, use what the computer says (newTaskPick; always a concrete value)
  const [model, setModel] = useState<string | null>(null);
  const [effort, setEffort] = useState<Effort | null>(null);
  // "All projects" tapped in the menu: back to the project picker page, the earlier choice is still there
  const [choosing, setChoosing] = useState(false);
  // New folder (like Claude, a folder can be created; the phone cannot browse other folders on the computer)
  // A computer with no projects at all: put it in the location it gives itself (~/Projects, so a new user can open the first task from the phone)
  const pcs = useSync().computers;
  const places = useMemo(() => {
    const known = folderPlaces(rows);
    if (known.length) return known;
    const pc = pcs[0];
    const parent = pc?.computer?.new_folder_parent;
    return parent && pc ? [{ pc: pcs.length > 1 ? pc.pc : '', pc_label: pcs.length > 1 ? pc.label : undefined, dir: parent }] : [];
  }, [rows, pcs]);
  const [folderSheet, setFolderSheet] = useState(false);
  const [folderName, setFolderName] = useState('');
  const [placeAt, setPlaceAt] = useState(0);
  // Voice input: the transcribed text goes at the cursor (ui/WriteField.tsx)
  const [usedVoice, setUsedVoice] = useState(false);
  const [toast, showToast] = useToast();
  const voice = useWriteVoice({ setText, onUsed: () => setUsedVoice(true), onNote: (k) => showToast(tr(k)) });
  // The input box sticks to the top of the keyboard
  const { rootRef, kbPad } = useModalKbPad();
  const now = Date.now();
  const top = modalTop(insets.top, true);

  // When arriving from the task page "Inside the project" or Today's "Start", the project is already chosen
  useEffect(() => {
    const pid = route?.params?.projectId ?? draft?.projectId;
    if (pid && !project) {
      const r = rows.find((x) => x.id === pid);
      if (r) (setProject(r), setBranch(r.git));
    }
  }, [route?.params?.projectId, draft, rows, project]);

  // The computer created the new folder (it opened, or it could not open but the folder is already there): swap in the row from the list, so sending again will not create it again
  useEffect(() => {
    if (!project?.new_folder) return;
    const real = rows.find((r) => r.path === project.path && splitQid(r.id).pc === splitQid(project.id).pc);
    if (real) setProject(real);
  }, [rows, project]);

  // Tapped "Send": the round button shows a green check at once and goes to the conversation page in a blink (repeated taps count once)
  const [openedAt, setOpenedAt] = useState(0);

  // Look at which computer the chosen project is on: only that one being offline counts as offline (when several computers are connected)
  const offline = project ? !(computerOf(s, project.id)?.online ?? false) : !s.pcOnline;
  const canSend = !!project && text.trim().length > 0 && !openedAt;
  const worktree = !!project?.git && branch;
  // Whether the computer holding this project knows the five official modes (it does if new_task_mode is present), and which one was most recently used on it
  const modePc = (pcs.find((p) => !!project && p.pc === pcOf(project.id)) ?? pcs[0])?.computer;
  const pcMode = modePc?.new_task_mode;
  const pcModes = !!pcMode;
  const mode: Mode = pickedMode ?? startMode(pcMode);
  const agents = offeredAgents(modePc);
  const agent = pickedAgent(pickedAgentName, agents);
  const chrome = chromeOn(pickedChrome, modePc);
  const pcInfo = project ? computerOf(s, project.id)?.computer : undefined;
  const models = useMemo(() => pcInfo?.models ?? [], [pcInfo]);
  // What is written at the bottom right is what gets sent (the input box does not show remaining quota, it shows the model and thinking depth in use)
  const shown = newTaskPick(models, pcInfo?.new_task_model, { model, effort });
  // Moved to a project on another computer: if that computer's list does not have the chosen model, follow what that computer says
  useEffect(() => {
    if (model && !models.some((m) => m.id === model)) setModel(null);
  }, [model, models]);

  const doSend = () => {
    if (!canSend || !project) return;
    if (!pcModes) keepTier(tier);
    const opts = { ...(pcModes ? { tier: tierFor(mode), mode, plan_first: false } : { tier, plan_first: plan }), worktree, ...(shown.model ? { model: shown.model } : {}), ...(shown.effort ? { effort: shown.effort } : {}), ...agentChromeOpts(agent, chrome) };
    const viaDaily = fromDaily && daily && daily.batch_id === fromDaily.batch_id ? { b: daily, item: fromDaily } : null;
    const folder = project.new_folder ? { new_folder: project.new_folder } : {};
    const p = { project_id: newTaskProjectId(project), text: text.trim(), ...opts, ...folder, ...(usedVoice ? { input: 'voice' as const } : {}) };
    const key = openNew({
      projectId: project.id,
      projectName: project.name,
      newFolder: !!project.new_folder,
      text: text.trim(),
      files,
      ...(viaDaily ? { daily: viaDaily.item } : {}),
      // For now the bottom right of the conversation page shows the model and thinking depth chosen here
      ...(shown.model ? { model: shown.model } : {}),
      ...(shown.effort ? { effort: shown.effort } : {}),
      // Attached files are sent together with the first message: task.new lists the files, then they are uploaded one by one; the computer opens the window only after receiving them all
      send: (ready, onFile) =>
        viaDaily
          ? act(viaDaily.b, viaDaily.item, 'start', { start_text: text.trim(), project_key: splitQid(project.id).id, project: project.name, task: opts })
          : ready.length
            ? sync.newTaskWithFiles(p, ready, fileIo, onFile)
            : sync.newTask(p),
    });
    setOpenedAt(Date.now());
    haptic('big');
    Keyboard.dismiss();
    // The green check is visible for a moment, then it goes. Close this popup first, then enter the task detail: replace cannot be used, since swapping a popup directly for a normal page leaves an invisible old page layer on iOS that blocks taps (seen on the simulator)
    setTimeout(() => {
      navigation.goBack();
      navigation.navigate('TaskDetail', { opening: key, from: tr(fromDaily ? 'tab.today' : 'tab.pane') });
    }, 250);
  };

  // Half-written text is kept; if it is opening or opened it is not kept (it is recorded again if it cannot open)
  const inFlight = !!openedAt;
  useEffect(() => {
    if (!fromDaily) keepDraft(inFlight ? null : { text, projectId: project?.new_folder ? undefined : project?.id, files });
  }, [fromDaily, inFlight, text, project, files]);

  const pick = (p: ProjectRow) => (haptic('pick'), setProject(p), setBranch(p.git), setChoosing(false));
  // When arriving from Today's "Start" there is no "New folder" (suggestions are always existing projects)
  const canNewFolder = places.length > 0 && !fromDaily;
  const openFolder = () => {
    Keyboard.dismiss();
    setFolderName('');
    setPlaceAt(0);
    setFolderSheet(true);
  };
  const folderOk = folderNameOk(folderName);
  const pickNewFolder = () => {
    const place = places[placeAt] ?? places[0];
    if (!place || !folderOk) return;
    pick(newFolderRow(place, folderName, new Date().toISOString()));
    setFolderSheet(false);
  };
  const folderSheetView = (
    <Sheet grouped visible={folderSheet} onDismiss={() => setFolderSheet(false)} title={tr('newtask.newFolder')} body={`${tr('newtask.newFolderNote')}\n${tr('newtask.trustFirst')}`}>
      <TextInput
        autoFocus
        autoCapitalize="none"
        autoCorrect={false}
        maxLength={80}
        value={folderName}
        onChangeText={setFolderName}
        onSubmitEditing={pickNewFolder}
        returnKeyType="done"
        placeholder={tr('newtask.newFolderName')}
        placeholderTextColor={t.textSub}
        accessibilityLabel={tr('newtask.newFolderName')}
        style={[styles.folderInput, { color: t.text, backgroundColor: t.card }]}
      />
      {folderName.trim() && !folderOk ? <Text style={{ color: t.redText, fontSize: 15, lineHeight: 20, paddingHorizontal: 18 }}>{tr('newtask.newFolderBad')}</Text> : null}
      <GroupHead>{tr('newtask.newFolderIn')}</GroupHead>
      <Group>
        {places.slice(0, 4).map((p, i, all) => (
          <React.Fragment key={p.pc + p.dir}>
            <Pressable accessibilityRole="radio" accessibilityState={{ selected: placeAt === i }} onPress={() => setPlaceAt(i)} style={({ pressed }) => [styles.place, pressed ? { backgroundColor: t.secondary } : null]}>
              <View style={{ flex: 1, gap: 2 }}>
                <Text numberOfLines={1} ellipsizeMode="head" style={[styles.mono, { color: t.text }]}>{p.dir}</Text>
                {p.pc_label ? <Text style={{ color: t.textSub, fontSize: 15 }}>{p.pc_label}</Text> : null}
              </View>
              {placeAt === i ? <Sym name="checkmark" else="checkOption" size={16} color={t.accentText} /> : null}
            </Pressable>
            {i < all.length - 1 ? <View style={[styles.sep, { backgroundColor: t.separator }]} /> : null}
          </React.Fragment>
        ))}
      </Group>
      <BigButton n={1} disabled={!folderOk} label={tr('newtask.ok')} feel="pick" onPress={pickNewFolder} />
    </Sheet>
  );

  // Pick a project first (step 0): one row per project, most recently used on top; with two or more computers connected, group by computer
  if (!project || choosing) {
    return (
      <View style={{ flex: 1 }}>
        <Page modal title={tr('newtask.pickProject')} onBack={project ? () => setChoosing(false) : undefined}>
          {/* No projects at all: if one can be created at the location the computer gives, say create; a newly created folder must be trusted once on the computer the first time, so say that first */}
          {rows.length === 0 ? <Empty title={tr(canNewFolder ? 'newtask.noProjectsNew' : 'newtask.noProjects')} body={canNewFolder ? tr('newtask.trustFirst') : undefined} /> : null}
          {groupByPc(rows, s.computers).map((g) => (
            <React.Fragment key={g.pc || 'one'}>
              {g.label ? <PcGroupHeader kind="status" label={g.label} online={g.online} noLink={g.noLink} /> : null}
              <Group>{g.rows.map((p, i) => <ProjectLine key={p.id} p={p} now={now} last={i === g.rows.length - 1} onPress={() => pick(p)} />)}</Group>
            </React.Fragment>
          ))}
          {canNewFolder ? <Group><Row action last title={tr('newtask.newFolder')} onPress={openFolder} /></Group> : null}
          {rows.length ? <Muted>{tr('newtask.onlyUsed')}</Muted> : null}
        </Page>
        {folderSheetView}
      </View>
    );
  }

  const tierValue = pcModes ? tr(`mode.${mode}`) : tr(`task.tier.${tier}`);
  // Whether the keyboard is up; whether this computer knows helpers and Chrome (old computers know neither, so there are no cards)
  const kb = kbPad > 0;
  const cards = !!agents || chrome !== null;
  return (
    // The input box must be above the keyboard: pad the bottom of the whole page by the keyboard height (kbPad, see above)
    <View ref={rootRef} style={{ flex: 1, backgroundColor: t.grouped, paddingBottom: kbPad }}>
      <ScrollView keyboardShouldPersistTaps="handled" contentInsetAdjustmentBehavior="never" style={{ flex: 1 }} contentContainerStyle={[styles.mid, cards && !kb ? styles.midCards : null, { paddingTop: top + BAR_H }]}>
        {/* The logo only goes in empty space: with the helper and Chrome cards, the space goes to the cards; it gives way when the keyboard is up so the project stays visible (it used to be pushed out when the keyboard came up) */}
        {cards || kb ? null : <Image source={require('../../assets/app-icon.png')} style={[styles.logo, { borderColor: t.separator }]} accessibilityIgnoresInvertColors accessible={false} />}
        {/* Which project to work in: tapping opens a system menu, the keyboard stays up (native behavior) */}
        <View style={{ alignItems: 'center', gap: 8 }}>
          <Text style={{ color: t.textSub, fontSize: 15 }}>{tr('newtask.panel.project')}</Text>
          <MenuButton
            feel="pick"
            items={projectMenu(rows, project, { canNew: canNewFolder }, tr)}
            say={`${tr('newtask.panel.project')} ${project.name}`}
            title={tr('newtask.panel.project')}
            disabled={inFlight}
            onPick={(id) => {
              if (id === 'new') return openFolder();
              if (id === 'all') return (Keyboard.dismiss(), setChoosing(true));
              const p = rows.find((r) => r.id === id);
              if (p) pick(p);
            }}
          >
            {/* The transparent glass style from Home (ui/btn.tsx clear): same look as the buttons across the app */}
            <View style={styles.where}>
              <Glass corner={23} />
              <Text numberOfLines={1} style={{ color: t.text, fontSize: 17, fontWeight: '600', flexShrink: 1 }}>{shortProject(project.name)}</Text>
              {project.pc_label ? <Text numberOfLines={1} style={{ color: t.textSub, fontSize: 15, flexShrink: 1 }}>{project.pc_label}</Text> : null}
              <Sym name="chevron.up.chevron.down" else="chevronDownSmall" size={12} color={t.textSub} />
            </View>
          </MenuButton>
        </View>
        {!project.git ? <Text style={[styles.note, { color: t.textSub }]}>{tr('newtask.notGitNote')}</Text> : null}
        {/* The opening state is on the round button; only when the computer is offline is there an extra line saying it will wait for it to come online */}
        {offline && s.lastSeenPc > 0 ? <Text style={[styles.note, { color: t.textSub }]}>{s.link === 'down' ? tr('newtask.notLinkedHint') : `${offlineTitle(s, tr)}\n${tr('newtask.offlineHint')}`}</Text> : null}
        {/* Helper, use Chrome: rarely chosen, so when the keyboard is down they are two big cards in the middle with clear text; when the keyboard is up they shrink to two small cards */}
        {cards && kb ? (
          <View style={styles.smalls}>
            {agents ? (
              <Pressable accessibilityRole="button" accessibilityLabel={`${tr('agent.title')} ${agent ?? tr('agent.none')}`} onPress={() => (Keyboard.dismiss(), setAgentsOpen(true))} style={({ pressed }) => [styles.small, { backgroundColor: t.card, opacity: pressed ? 0.6 : 1 }]}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={[styles.smallL, { color: t.textSub }]}>{tr('agent.title')}</Text>
                  <Text numberOfLines={1} style={[styles.smallV, { color: t.text }]}>{agent ?? tr('agent.none')}</Text>
                </View>
                <Sym name="chevron.right" else="chevronRight" size={11} color={t.textSub} />
              </Pressable>
            ) : null}
            {chrome !== null ? (
              <Pressable accessibilityRole="switch" accessibilityLabel={tr('newtask.chrome')} accessibilityState={{ checked: chrome }} onPress={() => (haptic('pick'), setPickedChrome(!chrome))} style={({ pressed }) => [styles.small, { backgroundColor: t.card, opacity: pressed ? 0.6 : 1 }]}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text style={[styles.smallL, { color: t.textSub }]}>{tr('newtask.chrome')}</Text>
                  <Text numberOfLines={1} style={[styles.smallV, { color: t.text }]}>{tr(chrome ? 'newtask.chromeOn' : 'newtask.chromeOff')}</Text>
                </View>
                <Switch value={chrome} onValueChange={(v) => setPickedChrome(v)} style={styles.smallSwitch} accessibilityElementsHidden importantForAccessibility="no" />
              </Pressable>
            ) : null}
          </View>
        ) : null}
        {cards && !kb && agents ? (
          <AgentCard agent={agent} offered={agents} open={agentsOpen} disabled={inFlight}
            onOpen={(o) => (LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut), setAgentsOpen(o))}
            onPick={(a) => (haptic('pick'), LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut), setPickedAgentName(a), setAgentsOpen(false))} />
        ) : null}
        {cards && !kb && chrome !== null ? (
          <View style={[styles.card, { backgroundColor: t.card }]}>
            <View style={styles.cardHead}>
              <Text style={[styles.cardTitle, { color: t.text }]}>{tr('newtask.chrome')}</Text>
              <Switch value={chrome} disabled={inFlight} onValueChange={(v) => (haptic('pick'), setPickedChrome(v))} accessibilityLabel={tr('newtask.chrome')} />
            </View>
            <Text style={[styles.cardBody, { color: t.textBody }]}>{tr('newtask.chromeNote')}</Text>
            <Text style={[styles.cardSmall, { color: t.textSub }]}>{tr('newtask.chromeExample')}</Text>
          </View>
        ) : null}
      </ScrollView>

      {/* Bottom: a row of settings, and below it the same input box as inside a task (same set as the Mac). flexShrink 0: when height is short, it is the scrollable content above that gets squeezed */}
      <View style={[styles.bottom, { paddingBottom: kbPad ? 8 : Math.max(12, insets.bottom - 8) }]}>
        {/* The two most-changed ones: mode and Worktree, Home's glass buttons; helper and Chrome are in the cards above */}
        <View style={styles.sets}>
          <MenuButton
            feel="pick"
            items={pcModes ? modeMenu({ mode, offered: offeredModes(modePc) }, tr) : tierMenu({ tier }, tr)}
            title={pcModes ? tr('mode.title') : tr('newtask.autoNote')}
            say={`${pcModes ? tr('mode.title') : tr('newtask.perm')} ${tierValue}`}
            onPick={(id) => {
              if (pcModes) return isMode(id) ? setPickedMode(id) : undefined;
              if (id === 'auto-more') return; // the row in "Details" is only a note
              const p = pickedTier(id);
              // The official auto mode is the default, selecting it no longer pops up "needs your approval"; selecting it turns "plan first" off
              if (p.tier === 'official') setPlan(false);
              setTier(p.tier);
            }}
          >
            <View style={styles.set}>
              <Glass corner={SET_H / 2} />
              <Text style={{ color: t.text, fontSize: 14, fontWeight: '600' }}>{tierValue}</Text>
              <Sym name="chevron.down" else="chevronDownSmall" size={10} color={t.textSub} />
            </View>
          </MenuButton>
          <Switchy label={tr('newtask.branch')} on={branch && project.git} off={!project.git} onPress={() => setBranch((x) => !x)} />
          {/* In the five official modes Plan is itself a mode, so there is no separate "plan first" */}
          {pcModes ? null : <Switchy label={tr('newtask.plan')} on={plan} off={tier === 'official'} onPress={() => setPlan((x) => !x)} />}
        </View>
        <WriteField
          autoFocus
          maxLength={2000}
          text={text}
          onChangeText={setText}
          voice={voice}
          busy={inFlight}
          files={files}
          onAddFiles={(list) => setFiles((x) => [...x, ...list])}
          onRemoveFile={(f) => setFiles((x) => x.filter((y) => y.uri !== f.uri))}
          corner={
            models.length ? (
              <ModelCorner
                corner={newTaskCorner(shown.model, shown.effort, models, tr)}
                items={modelMenu({ models, model: shown.model, effort: shown.effort }, tr)}
                title={tr('modelEffort.newNote')}
                disabled={inFlight}
                onPick={(k) => {
                  const p = pickedModel(k);
                  if (p.model !== undefined) setModel(p.model);
                  if (p.effort !== undefined) setEffort(p.effort);
                }}
              />
            ) : null
          }
          // On tap, show a green check at once and go straight to the conversation page
          send={{ say: openedAt ? tr('pane.delivered') : tr('newtask.send'), status: openedAt ? 'done' : undefined, disabled: !canSend, onPress: doSend }}
        />
      </View>

      <TopBar modal top={top} title={tr('pane.newTask')} onBack={() => navigation.goBack()} />

      {voice.sheets}
      <Toast text={toast} />

      {folderSheetView}



    </View>
  );
}

/** One project per row: the name, the path below it (truncated from the front, keeping the last folder name), and on the right the last-used time; if tasks are running, say how many. A folder that no longer exists is greyed and cannot be tapped. */
function ProjectLine({ p, now, last, onPress }: { p: ProjectRow; now: number; last: boolean; onPress: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const path = !p.exists ? tr('newtask.gone') : p.path;
  return (
    <>
      <Pressable accessibilityRole="button" accessibilityState={{ disabled: !p.exists }} disabled={!p.exists} onPress={onPress} style={({ pressed }) => [styles.project, pressed ? { backgroundColor: t.secondary } : null]}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text numberOfLines={1} style={{ color: p.exists ? t.text : t.textFaint, fontSize: 17, lineHeight: 22, fontWeight: '600' }}>{shortProject(p.name)}</Text>
          {path ? <Text numberOfLines={1} ellipsizeMode="head" style={p.exists ? [styles.mono, { color: t.textSub }] : { color: t.textFaint, fontSize: 15 }}>{path}</Text> : null}
        </View>
        {p.exists ? (
          <View style={{ alignItems: 'flex-end', gap: 2 }}>
            <Text style={{ color: t.textSub, fontSize: 14, fontVariant: ['tabular-nums'] }}>{whenAt(p.last_used, now, tr)}</Text>
            {p.doing ? <Text style={{ color: t.greenText, fontSize: 14, fontWeight: '600' }}>{tr('tasks.pDoing', { n: p.doing })}</Text> : null}
          </View>
        ) : null}
        {p.exists ? <Chevron /> : null}
      </Pressable>
      {last ? null : <View style={[styles.sep, { backgroundColor: t.separator }]} />}
    </>
  );
}

/** "✓ Worktree" and "Plan first": Home's glass buttons (ui/btn.tsx); when on, a light apricot with a check (warm), when off transparent glass with grey text; faded when unavailable */
function Switchy({ label, on, off, onPress }: { label: string; on: boolean; off: boolean; onPress: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <Btn
      kind={on ? 'warm' : 'clear'}
      size="small"
      height={SET_H}
      padX={14}
      label={label}
      say={`${label} ${tr(on ? 'newtask.chromeOn' : 'newtask.chromeOff')}`}
      icon={on ? (c: string) => <Sym name="checkmark" else="checkTiny" size={12} weight="bold" color={c} /> : undefined}
      disabled={off}
      feel="pick"
      onPress={onPress}
      textStyle={{ fontSize: 14, ...(on ? null : { color: t.textSub }) }}
      hitSlop={4}
    />
  );
}

/** Helper card: when collapsed, shows the one in use, a one-line note, and which others can be chosen; tapping "More" expands all in two columns in place, tapping one selects it and collapses */
function AgentCard({ agent, offered, open, disabled, onOpen, onPick }: { agent: string | null; offered: string[]; open: boolean; disabled: boolean; onOpen: (o: boolean) => void; onPick: (a: string | null) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const dark = t.bg === '#000000';
  const all = agentChoices(offered, tr);
  const now = all.find((c) => c.name === agent) ?? all[0];
  const head = (
    <View style={styles.cardHead}>
      <Text style={[styles.cardTitle, { color: t.text }]}>{tr('agent.title')}</Text>
      <View style={styles.more}>
        <Text style={{ color: t.textSub, fontSize: 15 }}>{tr(open ? 'agent.fold' : 'agent.more')}</Text>
        <Sym name={open ? 'chevron.up' : 'chevron.right'} else={open ? 'chevronUp' : 'chevronRight'} size={11} color={t.textSub} />
      </View>
    </View>
  );
  if (!open) {
    return (
      <Pressable accessibilityRole="button" accessibilityLabel={`${tr('agent.title')} ${now.title}`} accessibilityHint={tr('agent.more')} accessibilityState={{ expanded: false, disabled }} disabled={disabled} onPress={() => onOpen(true)} style={({ pressed }) => [styles.card, { backgroundColor: t.card, opacity: pressed ? 0.7 : 1 }]}>
        {head}
        <Text numberOfLines={1} style={[styles.agentNow, { color: t.text }]}>{now.title}</Text>
        {now.desc ? <Text style={[styles.cardBody, { color: t.textBody, marginTop: 2 }]}>{now.desc}</Text> : null}
        <Text style={[styles.cardSmall, { color: t.textSub, marginTop: 10 }]}>{tr('agent.canPick', { names: otherAgents(agent, offered, tr).join(' · ') })}</Text>
      </Pressable>
    );
  }
  return (
    <View style={[styles.card, { backgroundColor: t.card }]}>
      <Pressable accessibilityRole="button" accessibilityLabel={tr('agent.fold')} accessibilityState={{ expanded: true }} onPress={() => onOpen(false)} hitSlop={8}>{head}</Pressable>
      <View style={styles.grid}>
        {all.map((c) => {
          const on = c.name === agent;
          return (
            <Pressable key={c.name ?? '-'} accessibilityRole="radio" accessibilityLabel={c.desc ? `${c.title}，${c.desc}` : c.title} accessibilityState={{ selected: on, disabled }} disabled={disabled} onPress={() => onPick(c.name)}
              style={({ pressed }) => [styles.tile, on ? tone(t, 3) : well(dark), { opacity: pressed ? 0.6 : 1 }]}>
              <View style={styles.tileHead}>
                <Text style={[styles.tileName, { color: t.text }]}>{c.title}</Text>
                {on ? <Sym name="checkmark" else="checkTiny" size={12} weight="bold" color={t.accentText} /> : null}
              </View>
              {c.desc ? <Text style={[styles.tileDesc, { color: t.textBody }]}>{c.desc}</Text> : null}
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

/** Height of the row of buttons above the input box: one step shorter than Home's small buttons (36), sitting closer to the input box */
const SET_H = 34;

const styles = StyleSheet.create({
  project: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 18, paddingRight: 16, paddingVertical: 11 },
  sep: { height: StyleSheet.hairlineWidth, marginLeft: 18 },
  mono: { fontFamily: MONO, fontSize: 14, lineHeight: 19 },
  mid: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 18, paddingHorizontal: 16, paddingBottom: 12 },
  midCards: { justifyContent: 'flex-start', gap: 12 },
  logo: { width: 64, height: 64, borderRadius: 14.4, borderWidth: StyleSheet.hairlineWidth },
  where: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 46, borderRadius: 23, paddingLeft: 20, paddingRight: 16, maxWidth: 320, marginBottom: 6 },
  note: { fontSize: 15, lineHeight: 20, textAlign: 'center', paddingHorizontal: 12 },
  bottom: { flexShrink: 0, paddingHorizontal: 12, paddingTop: 4, gap: 8 },
  sets: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, paddingHorizontal: 2 },
  set: { flexDirection: 'row', alignItems: 'center', gap: 5, height: SET_H, paddingHorizontal: 14, borderRadius: SET_H / 2, borderCurve: 'continuous' },
  card: { alignSelf: 'stretch', borderRadius: 26, borderCurve: 'continuous', padding: 16 },
  cardHead: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 31 },
  cardTitle: { flex: 1, fontSize: 17, lineHeight: 22, fontWeight: '700' },
  cardBody: { fontSize: 15, lineHeight: 21, marginTop: 6 },
  cardSmall: { fontSize: 13, lineHeight: 18, marginTop: 4 },
  more: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  agentNow: { fontSize: 20, lineHeight: 26, fontWeight: '700', marginTop: 8 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 8, marginTop: 12 },
  tile: { width: '48.6%', borderRadius: 18, borderCurve: 'continuous', paddingHorizontal: 11, paddingVertical: 10 },
  tileHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 4 },
  tileName: { flex: 1, fontSize: 14, lineHeight: 19, fontWeight: '600', letterSpacing: -0.3 },
  tileDesc: { fontSize: 13, lineHeight: 17, marginTop: 3 },
  smalls: { alignSelf: 'stretch', flexDirection: 'row', gap: 8 },
  small: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 56, borderRadius: 18, borderCurve: 'continuous', paddingLeft: 14, paddingRight: 12 },
  smallL: { fontSize: 13, lineHeight: 17 },
  smallV: { fontSize: 15, lineHeight: 20, fontWeight: '600' },
  smallSwitch: { transform: [{ scale: 0.75 }], marginRight: -6 },
  files: { paddingHorizontal: 6, paddingBottom: 4 },
  left: { flex: 1, minWidth: 0, justifyContent: 'center', paddingLeft: 2 },
  folderInput: { minHeight: 52, borderRadius: 24, borderCurve: 'continuous', paddingHorizontal: 18, fontSize: 17 },
  place: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 10, paddingLeft: 18, paddingRight: 16, paddingVertical: 10 },
});
