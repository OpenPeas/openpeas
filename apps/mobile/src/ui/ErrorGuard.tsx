// Fallback when a page cannot be drawn: no crash, no white screen, say one plain sentence, and tap "Reopen" to go back to the home page.
import React from 'react';
import { useTranslation } from 'react-i18next';
import { keepError } from '../errors/log.ts';
import { launchReady } from '../links/appLinks.ts';
import { PillButton } from './kit';
import { FullNote } from './page';

function Oops({ again }: { again: () => void }) {
  const { t: tr } = useTranslation();
  return (
    <FullNote title={tr('oops.title')} body={tr('oops.body')}>
      <PillButton label={tr('oops.again')} kind="primary" onPress={again} />
    </FullNote>
  );
}

export class ErrorGuard extends React.Component<{ children: React.ReactNode; onAgain?: () => void }, { failed: boolean; n: number }> {
  state = { failed: false, n: 0 };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(e: unknown, info: { componentStack?: string | null }) {
    launchReady(); // when the very first page errors, do not let the launch screen cover this page
    void keepError('page', Object.assign(new Error(String((e as Error)?.message ?? e)), { name: (e as Error)?.name ?? 'Error', stack: (e as Error)?.stack, componentStack: info.componentStack }));
  }
  again = () => {
    this.props.onAgain?.();
    this.setState((s) => ({ failed: false, n: s.n + 1 }));
  };
  render() {
    if (this.state.failed) return <Oops again={this.again} />;
    return <React.Fragment key={this.state.n}>{this.props.children}</React.Fragment>;
  }
}
