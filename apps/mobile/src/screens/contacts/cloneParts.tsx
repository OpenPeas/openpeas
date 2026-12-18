// The clone parts on the chat page and the profile page (mockups ChatTier, ChatTierSheet, ChatTierOff, ProfileTier):
// the three-tier line under the name and the opened '{name} when they reach you', one card above the composer (what they asked waiting for my answer, what the clone drafted waiting for my tap, intent, 'answer like this everywhere?', only one shown at a time),
// and the cards the clone brings into the chat (clarifying questions, a tidied-up thing, three-line intent, quote, a finished page). What to lay out is in people/clone.ts and cloneCard.ts (tested); this only draws.
import React, { useState } from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useRaised, useTheme } from '../../theme/ThemeProvider';
import { txt } from '../../theme/tokens';
import { Sheet } from '../../ui/Sheet';
import { Group } from '../../ui/primitives';
import { animateNextLayout, cardStyle, PillButton } from '../../ui/kit';
import { haptic, Sym } from '../../ui/native';
import { noOrphan } from '../../ui/fmt.ts';
import { nameOf, type ContactView } from '../../people/model.ts';
import { introLines, TIER_KEY, tierLine, tierRows, type Aim, type CloneChat, type CloneLook, type Pending } from '../../people/clone.ts';
import { pageClosed, quoteOver, shownCard, type CardState, type QuoteCard, type ShownCard } from '../../people/cloneCard.ts';
import { Recap, Score } from './CloneKeepsake';
import { clone, useCloneLook } from '../../people/cloneApp.ts';
import { people } from '../../people/store.ts';
import { answerText } from '../../people/ask/view.ts';

const NOTE: Record<string, string> = { me: 'clone.tierMeNote', receive: 'clone.tierReceiveNote', receive_work: 'clone.tierWorkNote' };

/** '{name} when they reach you': one white card with three rows, the selected one has an orange check on the right, tapping a row switches to that tier and takes effect at once; when the clone is offline all three rows are grey with a sentence above saying why */
export function TierSheet({ c, visible, onDismiss }: { c: ContactView; visible: boolean; onDismiss: () => void }) {
  const t = useRaised();
  const { t: tr } = useTranslation();
  const look = useCloneLook();
  const name = nameOf(c);
  const rows = tierRows(c, look);
  return (
    <Sheet visible={visible} onDismiss={onDismiss} title={tr('contactProfile.tierRow', { name })} body={look === 'online' ? undefined : tr('clone.tierOff', { name })}>
      <Group>
        {rows.map((r, i) => (
          <Pressable
            key={r.tier}
            accessibilityRole="radio"
            accessibilityState={{ checked: r.on, disabled: !r.can }}
            disabled={!r.can}
            onPress={() => (haptic('pick'), r.on ? undefined : people.setTier(c.account_id, r.tier), onDismiss())}
            style={({ pressed }) => [styles.tier, i ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.separator } : null, pressed ? { backgroundColor: t.secondary } : null]}
          >
            <View style={{ flex: 1, gap: 3 }}>
              <Text style={{ color: r.can ? t.text : t.textFaint, fontSize: 17, lineHeight: 22, fontWeight: '600' }}>{tr(TIER_KEY[r.tier])}</Text>
              <Text style={{ color: r.can || r.webNote ? t.textSub : t.textFaint, fontSize: 15, lineHeight: 20 }}>{tr(r.webNote ? 'clone.tierWebNote' : NOTE[r.tier], { name })}</Text>
            </View>
            <View style={{ width: 22, alignItems: 'center' }}>{r.on ? <Sym name="checkmark" else="checkTiny" size={17} weight="semibold" color={r.can ? t.accentText : t.textFaint} /> : null}</View>
          </Pressable>
        ))}
      </Group>
    </Sheet>
  );
}

/**
 * The pill under the name: which tier applies to them now, tap to change (turning the clone off means switching to 'I handle it myself'); not shown when the clone is not on or it is not known yet.
 * The clone receiving is green (green is the clone), handling it myself or offline is grey (it used to be just a small grey line and it did not look tappable).
 */
export function TierLine({ c, look, onPress }: { c: ContactView; look: CloneLook; onPress: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const line = tierLine(c, look);
  if (!line) return null;
  const on = !line.off && line.key !== TIER_KEY.me;
  const color = on ? t.greenText : t.textSub;
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={`${tr('contactProfile.tierRow', { name: nameOf(c) })}，${tr(line.key)}`} onPress={onPress} hitSlop={{ top: 4, bottom: 12, left: 24, right: 24 }} style={({ pressed }) => [styles.tierLine, { backgroundColor: on ? t.bubbleClone : t.secondary, opacity: pressed ? 0.5 : 1 }]}>
      <Text numberOfLines={1} style={{ color, fontSize: 14, lineHeight: 18, fontWeight: '600' }}>{tr(line.key)}</Text>
      <Sym name="chevron.down" else="chevronDown" size={10} weight="semibold" color={color} />
    </Pressable>
  );
}

// ---------------------------------------------------------------- // ---------------------------------------------------------------- the card above the composer
type StripProps = {
  x: CloneChat;
  name: string;
  /** Who this line in the composer goes to: fixed the moment typing starts; if not typing, whatever is shown stays */
  aim: Aim;
  /** Typing: whatever is shown at that moment stays, and a new question arriving midway waits until it is sent */
  typing: boolean;
  /** The clone can relay messages now (online, and this phone can hand things to it) */
  relay: boolean;
  /** They have deleted their account */
  gone: boolean;
  /** The line being edited is still waiting for my tap */
  editOpen: boolean;
  onEdit: (p: Pending) => void;
  onDrop: (p: Pending) => void;
  /** 'I will reply myself': focus the composer */
  onWrite?: () => void;
};
/** Only one at a time (one thing per screen): what they asked -> what the clone drafted -> answer like this everywhere? -> intent -> one grey line */
export function CloneStrip(p: StripProps) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const said = p.x.late ? tr('clone.tooLate') : p.x.line;
  // the last action did not work: why is written above the card (the card is put back)
  return (
    <>
      {said && !p.typing ? <Text accessibilityLiveRegion="polite" style={[styles.line, { color: t.textSub }]}>{noOrphan(said)}</Text> : null}
      <StripBody {...p} />
    </>
  );
}
function StripBody({ x, name, aim, typing, relay, gone, editOpen, onEdit, onDrop, onWrite }: StripProps) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const now = Date.now();
  const gray = (s: string, key?: string) => <Text key={key} lineBreakStrategyIOS="standard" style={[styles.small, { color: t.textSub }]}>{noOrphan(s)}</Text>;
  const card = (children: React.ReactNode) => <View style={[cardStyle(t), styles.strip]}>{children}</View>;
  const line = (s: string) => <Text accessibilityLiveRegion="polite" style={[styles.line, { color: t.textSub }]}>{noOrphan(s)}</Text>;
  if (gone) return null;
  if (aim.to === 'edit') return line(tr(editOpen ? 'clone.editing' : 'clone.editGone'));
  if (aim.to === 'redo') return line(tr('clone.redoing'));
  // after it was decided, someone answered elsewhere or the clone went offline: the question is still written as before, and it says clearly whose message is sent now
  const q = aim.notice;
  if (q) {
    const open = x.question?.id === q.id;
    return card(
      <>
        {gray(tr('home.ask.cloneStuck', { name }))}
        <Text style={[txt.body, { color: t.text, fontWeight: '600' }]}>{q.line || q.title}</Text>
        {gray(tr(!open ? 'clone.answerGone' : aim.to === 'answer' && relay ? 'clone.answerNote' : aim.to === 'answer' ? 'clone.answerWait' : 'clone.answerSelf', { name }))}
      </>,
    );
  }
  if (typing) return null;
  if (x.pending) {
    const p = x.pending;
    // used up the allowed count but wants to make one more: there is no text to change, only ask whether to do it
    if (p.reason === 'build')
      return card(
        <>
          {x.more ? gray(tr('clone.moreDrafts', { n: x.more })) : null}
          <Text style={[txt.body, { color: t.text, fontWeight: '600' }]}>{tr('clone.buildAsk', { name })}</Text>
          {x.why?.line ? gray(x.why.line) : null}
          <View style={styles.buttons}>
            <PillButton tight label={tr('clone.dontBuild')} onPress={() => (animateNextLayout(), onDrop(p))} style={{ flex: 1 }} />
            <PillButton tight kind="primary" feel="done" label={tr('clone.goBuild')} onPress={() => (animateNextLayout(), clone.approve(p.id))} style={{ flex: 1 }} />
          </View>
        </>,
      );
    const c = shownCard(p.card);
    const go = p.reason === 'time' ? 'clone.goTime' : p.reason === 'quote' ? 'clone.goQuote' : 'clone.goSend';
    return card(
      <>
        {gray([tr('clone.drafted'), x.more ? tr('clone.moreDrafts', { n: x.more }) : ''].filter(Boolean).join(' · '))}
        {p.text ? <Text style={[txt.body, { color: t.text }]}>{p.text}</Text> : null}
        {p.heed ? gray(p.heed) : null}
        {c?.kind === 'quote' ? <Quote c={c} now={now} /> : null}
        {p.files?.length ? gray(tr('clone.withFiles', { names: p.files.join(' · ') })) : null}
        <View style={styles.buttons}>
          <PillButton tight label={tr('clone.dontSend')} onPress={() => (animateNextLayout(), onDrop(p))} style={{ flex: 1 }} />
          <PillButton tight label={tr('clone.change')} onPress={() => onEdit(p)} style={{ flex: 1 }} />
          <PillButton tight kind="primary" feel="done" label={tr(go)} onPress={() => (animateNextLayout(), clone.approve(p.id))} style={{ flex: 1.5 }} />
        </View>
      </>,
    );
  }
  if (x.keep) {
    const k = x.keep;
    const peer = x.keepPeer;
    return (
      <View style={[cardStyle(t), styles.keep]}>
        <Text style={{ flex: 1, color: t.textBody, fontSize: 15, lineHeight: 20 }}>{tr('clone.keepAsk', { q: k.question })}</Text>
        <Pressable accessibilityRole="button" accessibilityLabel={tr('common.close')} hitSlop={12} onPress={() => (animateNextLayout(), clone.keep(peer, false))}>
          <Sym name="xmark" else="closeSmall" size={13} weight="semibold" color={t.textFaint} />
        </Pressable>
        <PillButton compact feel="done" label={tr('clone.keep')} onPress={() => (animateNextLayout(), clone.keep(peer, true))} />
      </View>
    );
  }
  if (x.intro) {
    const n = x.intro;
    const l = n.intro ?? introLines(n.line);
    return card(
      <>
        {gray(tr('clone.introHead', { name }))}
        {l ? <Three who={l.who} about={l.about} want={l.want} /> : <Text style={[txt.body, { color: t.text }]}>{n.line}</Text>}
        {/* only I can see it: let the clone carry on (equivalent to my nod), or I reply myself (focus the composer); the same item on the home page is closed on both sides wherever it is handled */}
        <View style={styles.buttons}>
          <PillButton tight label={tr('clone.selfReply')} onPress={() => (animateNextLayout(), clone.seen(n.id), onWrite?.())} style={{ flex: 1 }} />
          <PillButton tight kind="primary" feel="done" label={tr('clone.letGo')} onPress={() => (animateNextLayout(), clone.go(n.id))} style={{ flex: 1.4 }} />
        </View>
      </>,
    );
  }
  if (x.capped) return line([x.capped.title, x.capped.line].filter(Boolean).join('\n'));
  return null;
}

// ---------------------------------------------------------------- // ---------------------------------------------------------------- cards in the chat
function Three({ who, about, want }: { who: string; about: string; want: string }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const rows: [string, string][] = [[tr('clone.who'), who], [tr('clone.about'), about], [tr('clone.want'), want]];
  return (
    <View style={{ gap: 6 }}>
      {rows.filter(([, v]) => v).map(([k, v]) => (
        <View key={k} style={{ gap: 1 }}>
          <Text style={[styles.small, { color: t.textSub }]}>{k}</Text>
          <Text style={[txt.body, { color: t.text }]}>{v}</Text>
        </View>
      ))}
    </View>
  );
}

function Quote({ c, now }: { c: QuoteCard; now: number }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const over = quoteOver(c, now);
  const ink = over ? t.textFaint : t.text;
  const until = c.valid_until && !over ? new Date(c.valid_until) : null;
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: ink, fontSize: 17, lineHeight: 22, fontWeight: '600' }}>{c.title}</Text>
      {c.lines.map((x, i) => (
        <View key={i} style={styles.amount}>
          <Text style={{ flex: 1, color: over ? t.textFaint : t.textBody, fontSize: 16, lineHeight: 21 }}>{x.label}</Text>
          <Text style={{ color: ink, fontSize: 16, lineHeight: 21, fontVariant: ['tabular-nums'] }}>{x.amount}</Text>
        </View>
      ))}
      <View style={[styles.amount, styles.total, { borderTopColor: t.separator }]}>
        <Text style={{ flex: 1, color: ink, fontSize: 16, lineHeight: 21, fontWeight: '600' }}>{tr('clone.total')}</Text>
        <Text style={{ color: ink, fontSize: 17, lineHeight: 22, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{c.total}</Text>
      </View>
      {c.note ? <Text style={[styles.small, { color: t.textSub }]}>{noOrphan(c.note)}</Text> : null}
      {over ? <Text style={[styles.small, { color: t.textSub }]}>{tr('clone.quoteOver')}</Text> : until ? <Text style={[styles.small, { color: t.textSub }]}>{tr('clone.quoteUntil', { date: tr('tasks.date', { m: until.getMonth() + 1, d: until.getDate() }) })}</Text> : null}
    </View>
  );
}

/** Pages the clone made and web addresses in text: always opened in the phone's default browser, not inside the app */
export const openOutside = (url: string) => void (/^https:\/\//.test(url) && Linking.openURL(url).catch(() => {}));

/** Web addresses in what the clone says can be tapped */
export function LinkText({ text, style }: { text: string; style: any }) {
  const t = useTheme();
  const parts = text.split(/(https:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+)/g);
  if (parts.length === 1) return <Text style={style}>{text}</Text>;
  return (
    <Text style={style}>
      {parts.map((x, i) =>
        i % 2 ? (
          <Text key={i} accessibilityRole="link" style={{ color: t.accentText }} onPress={() => openOutside(x)}>
            {x}
          </Text>
        ) : (
          x
        ),
      )}
    </Text>
  );
}

/** name/** name: what the other side is called ('hand to {name}'). Buttons only when live */
export function CardView({ c, state, name, mine, shot, gone, onDelete, onSay, onWrite, onHand }: { /** I have already deleted this intro page */ gone?: boolean; /** Delete my own intro page */ onDelete?: (pageId: string) => void; /** What my clone sent out (the number of things it can make belongs to the other side, not written here) */ mine?: boolean; /** The view of work half done or done */ shot?: React.ReactNode; c: ShownCard; state: CardState; name: string; /** Chosen: sent as an ordinary sentence */ onSay: (text: string) => void; /** 'None fit, write my own' and 'Edit': go and write in the composer */ onWrite: () => void; onHand: () => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  const [picks, setPicks] = useState<string[]>([]);
  const live = state === 'live';
  const hand = (
    <>
      {live ? (
        <View style={styles.buttons}>
          <PillButton tight label={tr('clone.change')} onPress={onWrite} style={{ flex: 1 }} />
          <PillButton tight kind="primary" feel="done" label={tr('clone.handTo', { name })} onPress={onHand} style={{ flex: 1.5 }} />
        </View>
      ) : state === 'shown' ? null : (
        <Text style={[styles.small, { color: t.textSub }]}>{tr(state === 'handed' ? 'clone.handed' : 'clone.oldCard', { name })}</Text>
      )}
    </>
  );
  let body: React.ReactNode;
  if (c.kind === 'clarify') {
    const tap = (x: string) => {
      haptic('pick');
      if (!c.multi) return onSay(x);
      setPicks((all) => (all.includes(x) ? all.filter((y) => y !== x) : [...all, x]));
    };
    body = (
      <>
        {c.question ? <Text style={[txt.body, { color: t.text }]}>{c.question}</Text> : null}
        {c.options.map((o) => {
          const on = picks.includes(o.label);
          return (
            <Pressable key={o.label} accessibilityRole={c.multi ? 'checkbox' : 'button'} accessibilityState={{ disabled: !live, ...(c.multi ? { checked: on } : {}) }} disabled={!live} onPress={() => tap(o.label)} style={({ pressed }) => [styles.option, { backgroundColor: live ? t.option : t.secondary, opacity: pressed ? 0.6 : 1 }]}>
              <View style={{ flex: 1, gap: 1 }}>
                <Text style={{ color: live ? t.text : t.textSub, fontSize: 16, lineHeight: 21 }}>{o.label}</Text>
                {o.note ? <Text style={[styles.small, { color: t.textSub }]}>{o.note}</Text> : null}
              </View>
              {c.multi && on ? <Sym name="checkmark" else="checkTiny" size={15} weight="semibold" color={t.accentText} /> : null}
            </Pressable>
          );
        })}
        {live ? (
          // two buttons stacked: the card is narrow, and side by side 'None fit, write my own' would not fit
          <>
            {c.multi ? <PillButton tight kind="primary" feel="done" disabled={!picks.length} label={tr('contactChat.send')} onPress={() => onSay(answerText({ question_id: '', picks }))} /> : null}
            <PillButton tight label={tr('clone.noneFit')} onPress={onWrite} />
          </>
        ) : null}
      </>
    );
  } else if (c.kind === 'ask_card') {
    body = (
      <>
        <Text style={{ color: t.text, fontSize: 17, lineHeight: 22, fontWeight: '600' }}>{c.title}</Text>
        <Text style={[txt.body, { color: t.textBody }]}>{c.one_line}</Text>
        <Text style={[styles.small, { color: t.textSub }]}>{tr('clone.doneWhen')}</Text>
        {c.items.map((x, i) => (
          <View key={i} style={{ flexDirection: 'row', gap: 8 }}>
            <Text style={{ color: t.textSub, fontSize: 16, lineHeight: 22 }}>{i + 1}</Text>
            <Text style={{ flex: 1, color: t.text, fontSize: 16, lineHeight: 22 }}>{x}</Text>
          </View>
        ))}
        {hand}
      </>
    );
  } else if (c.kind === 'intro_card') {
    body = (
      <>
        <Three who={c.who} about={c.about} want={c.want} />
        {hand}
      </>
    );
  } else if (c.kind === 'quiz')
    // a quiz question: three equally light options, none marked as recommended, and no 'write my own'
    body = (
      <>
        <Text style={[txt.body, { color: t.text }]}>{c.question}</Text>
        {c.options.map((o) => (
          <Pressable key={o.label} accessibilityRole="button" accessibilityState={{ disabled: !live }} disabled={!live} onPress={() => (haptic('pick'), onSay(o.label))} style={({ pressed }) => [styles.option, { backgroundColor: live ? t.option : t.secondary, opacity: pressed ? 0.6 : 1 }]}>
            <Text style={{ flex: 1, color: live ? t.text : t.textSub, fontSize: 16, lineHeight: 21 }}>{o.label}</Text>
          </Pressable>
        ))}
      </>
    );
  else if (c.kind === 'score') body = <Score c={c} name={name} mine={mine} live={!mine} onAgain={() => onSay(tr('clone.quizAgain'))} />;
  else if (c.kind === 'recap') body = <Recap c={c} name={name} mine={mine} />;
  else if (c.kind === 'quote') body = <Quote c={c} now={Date.now()} />;
  else if (c.kind === 'sheet')
    // looks like the quote, with no total
    body = (
      <>
        <Text style={[styles.cardTitle, { color: t.text }]}>{c.title}</Text>
        {c.rows.map((x, i) => (
          <View key={i} accessible accessibilityLabel={`${x.label}，${x.text}`} style={styles.amount}>
            <Text style={{ color: t.textSub, fontSize: 16, lineHeight: 21, maxWidth: '40%' }}>{x.label}</Text>
            <Text style={{ flex: 1, color: t.text, fontSize: 16, lineHeight: 21, textAlign: 'right' }}>{x.text}</Text>
          </View>
        ))}
        {c.note ? <Text style={[styles.small, { color: t.textSub }]}>{noOrphan(c.note)}</Text> : null}
      </>
    );
  else if (c.kind === 'build_run')
    // same as on the web: how far it got and the half-done view; if it did not get made just one sentence
    body = c.failed ? (
      <>
        <Text style={[styles.cardTitle, { color: t.text }]}>{c.title}</Text>
        <Text style={[styles.small, { color: t.textSub }]}>{tr('clone.buildFailed')}</Text>
      </>
    ) : (
      <>
        {shot}
        <Text style={[styles.cardTitle, { color: t.text }]}>{tr('clone.buildDoing', { title: c.title })}</Text>
        {c.steps.map((x, i) => (
          <View key={i} accessible accessibilityLabel={[x.label, x.note].filter(Boolean).join('，')} accessibilityState={{ checked: x.state === 'done', busy: x.state === 'doing' }} style={styles.step}>
            <View style={styles.mark}>{x.state === 'done' ? <Sym name="checkmark" else="checkTiny" size={13} weight="bold" color={t.greenText} /> : <View style={[styles.stepDot, x.state === 'doing' ? { backgroundColor: t.accentText } : { borderWidth: 1.5, borderColor: t.textFaint }]} />}</View>
            <View style={{ flex: 1, gap: 1 }}>
              <Text style={{ color: x.state === 'todo' ? t.textSub : t.text, fontSize: 16, lineHeight: 21 }}>{x.label}</Text>
              {x.note ? <Text style={[styles.small, { color: t.textSub }]}>{x.note}</Text> : null}
            </View>
          </View>
        ))}
        <Text style={[styles.small, { color: t.textSub }]}>{tr('clone.buildEta')}</Text>
      </>
    );
  else {
    const closed = gone || pageClosed(c, Date.now());
    body = (
      <>
        {closed ? null : shot}
        <Text style={[styles.cardTitle, { color: closed ? t.textSub : t.text }]}>{c.title}</Text>
        <Text style={[styles.small, { color: t.textSub }]}>{tr(closed ? 'clone.buildClosed' : !mine && c.left !== undefined ? 'clone.buildLeft' : 'clone.buildKeep', { n: c.left })}</Text>
        {closed || !c.url ? null : <PillButton kind="primary" label={tr('clone.openPage')} onPress={() => openOutside(c.url)} />}
        {closed || mine || !c.intro || !c.page_id || !onDelete ? null : (
          <Pressable accessibilityRole="button" hitSlop={8} onPress={() => onDelete(c.page_id!)} style={({ pressed }) => ({ alignSelf: 'center', paddingVertical: 4, opacity: pressed ? 0.5 : 1 })}>
            <Text style={{ color: t.redText, fontSize: 16, lineHeight: 21 }}>{tr('clone.pageDelete')}</Text>
          </Pressable>
        )}
      </>
    );
  }
  return <View style={[styles.card, { backgroundColor: t.card }]}>{body}</View>;
}

const styles = StyleSheet.create({
  tier: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 13, paddingLeft: 18, paddingRight: 16, minHeight: 64 },
  tierLine: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 3, height: 28, borderRadius: 14, paddingHorizontal: 12, maxWidth: '100%' },
  strip: { gap: 8, paddingHorizontal: 16, paddingVertical: 13, marginBottom: 8 },
  keep: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingLeft: 16, paddingRight: 10, paddingVertical: 10, marginBottom: 8 },
  small: { fontSize: 13, lineHeight: 18 },
  line: { textAlign: 'center', fontSize: 13, lineHeight: 18, paddingBottom: 6, paddingHorizontal: 8 },
  buttons: { flexDirection: 'row', gap: 8, marginTop: 4 },
  card: { borderRadius: 18, borderCurve: 'continuous', paddingHorizontal: 14, paddingVertical: 12, gap: 8, minWidth: 240, alignSelf: 'stretch' },
  cardTitle: { fontSize: 17, lineHeight: 22, fontWeight: '600' },
  step: { flexDirection: 'row', gap: 10 },
  mark: { width: 16, height: 21, alignItems: 'center', justifyContent: 'center' },
  stepDot: { width: 10, height: 10, borderRadius: 5 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 14, borderCurve: 'continuous', paddingHorizontal: 12, paddingVertical: 10, minHeight: 44 },
  amount: { flexDirection: 'row', gap: 12 },
  total: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 6 },
});
