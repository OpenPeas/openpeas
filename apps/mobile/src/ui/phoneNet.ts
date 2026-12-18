// Whether the phone itself has network (PPNet: iOS asks the system network state, Android asks the system's current network). Asked only while the "Not connected yet" row is shown, once every 2 seconds.
// Anything the system cannot say for sure (just launched and has not answered, the system did not let this app go online, Android has not yet validated whether this network works) is always unknown, so the UI does not say which side is at fault.
import { useEffect, useState } from 'react';
import { NativeModules } from 'react-native';
import type { PhoneNet } from './connFace.ts';

const native = () => NativeModules.PPNet as { status?: () => Promise<string> } | undefined;
const EVERY_MS = 2_000;

export function usePhoneNet(): PhoneNet {
  const [net, setNet] = useState<PhoneNet>('unknown');
  useEffect(() => {
    let on = true;
    const look = () =>
      void native()
        ?.status?.()
        .then(
          (x) => on && setNet(x === 'none' || x === 'up' ? x : 'unknown'),
          () => on && setNet('unknown'),
        );
    look();
    const timer = setInterval(look, EVERY_MS);
    return () => {
      on = false;
      clearInterval(timer);
    };
  }, []);
  return net;
}
