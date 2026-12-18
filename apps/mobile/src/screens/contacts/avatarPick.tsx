// Pick an avatar: tapping the avatar opens a system menu 'Take photo', 'Choose from library' (with an extra 'No photo' when there is one),
// after choosing it first goes to the full-page 'Move and Scale' (AvatarCrop: move and scale yourself, small-size previews below); only tapping 'Choose' crops and compresses it to a 256x256 JPEG (<= 40 KB).
// The library opens only once: before, if the result was over 40 KB after compression the library opened again for a re-pick, which looked like the choice did not take.
// Old builds have no native crop: as before, crop from the exact centre and compress small enough in one pass.
import type React from 'react';
import { useState } from 'react';
import { PermissionsAndroid, Platform, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { launchCamera, launchImageLibrary } from 'react-native-image-picker';
import { useTheme } from '../../theme/ThemeProvider';
import { Avatar } from '../../ui/Avatar';
import { tone, toneText } from '../../ui/buttons';
import { MenuButton } from '../../ui/menu';
import { Sym } from '../../ui/native';
import { AVATAR_SIDE } from '../../people/profile.ts';
import { canCropAvatar } from '../../people/native';
import { AvatarCrop, type Source } from './AvatarCrop';

export type Picked = { kind: 'photo'; b64: string } | { kind: 'none' } | { kind: 'cancel' } | { kind: 'error' };
type Got = { kind: 'source'; src: Source } | Picked;

const bytesOf = (b64: string) => Math.floor((b64.replace(/=+$/, '').length * 3) / 4);
/** The photo used for 'Move and Scale': big enough to zoom in and see clearly, but not too large (long edge 2048) */
const SOURCE_SIDE = 2048;

async function pickAvatar(camera: boolean): Promise<Got> {
  if (camera && Platform.OS === 'android' && (await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA).catch(() => null)) !== PermissionsAndroid.RESULTS.GRANTED) return { kind: 'error' };
  const crop = canCropAvatar();
  const opts = crop
    ? { mediaType: 'photo' as const, selectionLimit: 1, maxWidth: SOURCE_SIDE, maxHeight: SOURCE_SIDE, quality: 0.9 as const, includeBase64: false, cameraType: 'front' as const }
    : { mediaType: 'photo' as const, selectionLimit: 1, maxWidth: AVATAR_SIDE, maxHeight: AVATAR_SIDE, quality: 0.5 as const, includeBase64: true, cameraType: 'front' as const };
  const res = camera ? await launchCamera(opts) : await launchImageLibrary(opts);
  if (res.didCancel) return { kind: 'cancel' };
  const a = res.assets?.[0];
  if (res.errorCode || !a) return { kind: 'error' };
  if (crop) return a.uri && a.width && a.height ? { kind: 'source', src: { uri: a.uri, w: a.width, h: a.height } } : { kind: 'error' };
  // old build: compress once at 0.5, which keeps a 256x256 JPEG within 40 KB; if it still goes over, hand it on, and the page says 'photo not uploaded' when saving
  return a.base64 && bytesOf(a.base64) > 0 ? { kind: 'photo', b64: a.base64 } : { kind: 'error' };
}

/** The block wrapping the avatar: tapping opens the menu */
function AvatarMenu({ hasPhoto, onPicked, children }: { hasPhoto: boolean; onPicked: (p: Picked) => void; children: React.ReactNode }) {
  const { t: tr } = useTranslation();
  const [src, setSrc] = useState<Source | null>(null);
  const got = async (id: string) => {
    if (id === 'none') return onPicked({ kind: 'none' });
    const g = await pickAvatar(id === 'camera');
    if (g.kind !== 'source') return onPicked(g);
    // wait for the library page to finish closing before pushing 'Move and Scale', otherwise on iOS the new page may fail to push
    if (Platform.OS === 'ios') await new Promise<void>((r) => setTimeout(r, 350));
    setSrc(g.src);
  };
  const items = [
    { id: 'camera', title: tr('profileSetup.takePhoto'), symbol: 'camera' },
    { id: 'library', title: tr('profileSetup.pickPhoto'), symbol: 'photo.on.rectangle' },
    ...(hasPhoto ? [{ id: 'none', title: tr('profileSetup.noPhoto'), symbol: 'person.crop.circle.badge.xmark', danger: true }] : []),
  ];
  return (
    <>
      <MenuButton say={tr(hasPhoto ? 'profileSetup.changePhoto' : 'profileSetup.addPhoto')} items={items} onPick={(id) => void got(id)}>
        {children}
      </MenuButton>
      <AvatarCrop src={src} onCancel={() => setSrc(null)} onDone={(b64) => {
          setSrc(null);
          onPicked({ kind: 'photo', b64 });
        }} />
    </>
  );
}

/** My own big avatar with a visible button below, 'Put a photo' / 'Change avatar': tapping the avatar or the button opens the same menu (with only an avatar and no button, people did not know where to set it) */
export function AvatarEdit({ name, email, photo, size, onPicked }: { name: string; email?: string | null; photo?: string | null; size: number; onPicked: (p: Picked) => void }) {
  const t = useTheme();
  const { t: tr } = useTranslation();
  return (
    <View style={{ alignSelf: 'center' }}>
      <AvatarMenu hasPhoto={!!photo} onPicked={onPicked}>
        <View style={{ alignItems: 'center', gap: 12 }}>
          <Avatar name={name} email={email} photo={photo} size={size} />
          <View style={[tone(t, photo ? 3 : 2), { minHeight: 44, borderRadius: 22, borderCurve: 'continuous', paddingHorizontal: 18, paddingVertical: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7 }]}>
            <Sym name="camera.fill" else="camera" size={15} color={toneText(t, photo ? 3 : 2)} />
            <Text style={{ color: toneText(t, photo ? 3 : 2), fontSize: 16, lineHeight: 21, fontWeight: '600' }}>{tr(photo ? 'profileSetup.changePhoto' : 'profileSetup.addPhoto')}</Text>
          </View>
        </View>
      </AvatarMenu>
    </View>
  );
}
