# Contacts notification extension (CouchShipNotify) and sensitive image detection: to do at the unified build

The source files are written, but **this extension has not been added to `project.pbxproj`, and the permission for sensitive content detection has not been added to the main app's entitlements file**. Reason: release builds are manually signed with provisioning profiles specified by name (the Live Activity one is `CouchShip Live Activity App Store`); if a new extension or new capability is added before its profile exists, the TestFlight build fails to sign and the whole package cannot be built. Do the steps below in the developer account first, then change the project together.

Already added to the project: the main app's `PPPeople.swift` and `PPPeople.m` (entry points for opening files in the system preview and for sensitive image detection; without the permission, detection always answers "not sensitive" and the image is shown as usual, so building and signing are not affected).

## 1. Developer account (developer.apple.com)

1. Create the App ID `com.contrarian.couchship.notify`, enable **App Groups**, and pick `group.com.contrarian.couchship` (the same group as the main app and the Live Activity).
2. Add the **Sensitive Content Analysis** capability (`com.apple.developer.sensitivecontentanalysis.client`) to the main app's App ID `com.contrarian.couchship`.
3. Regenerate the main app's App Store provisioning profile (with the new capability) and create an App Store provisioning profile for the extension, suggested name `CouchShip Notify App Store`.

## 2. Add the extension in Xcode

File › New › Target › **Notification Service Extension**, name `CouchShipNotify`, language Swift, do not "Activate scheme". Then delete the `NotificationService.swift` and `Info.plist` that Xcode generated and replace them with the three ready-made files in this directory:

- `NotificationService.swift` (the rules can be unit-tested on the computer: run `test.sh` in this directory, and do not add `test/` to the project; single file, uses only the system's CryptoKit, UserNotifications and Security; it already passed `swiftc -typecheck` separately, iOS 17.2 simulator SDK)
- `Info.plist`
- `CouchShipNotify.entitlements`

Build settings: copy them from the Live Activity extension (`CouchShipLiveActivity`):

| Setting | Value |
|---|---|
| `PRODUCT_BUNDLE_IDENTIFIER` | `com.contrarian.couchship.notify` |
| `INFOPLIST_FILE` | `CouchShipNotify/Info.plist` |
| `CODE_SIGN_ENTITLEMENTS` | `CouchShipNotify/CouchShipNotify.entitlements` |
| `IPHONEOS_DEPLOYMENT_TARGET` | 15.1 (same as the main app; `interruptionLevel` is already wrapped in `#available`) |
| `CODE_SIGN_STYLE` | Automatic for Debug; manual for Release `[sdk=iphoneos*]`, `PROVISIONING_PROFILE_SPECIFIER` = the one from step 1, `DEVELOPMENT_TEAM` = G5KT4WLLSM, `CODE_SIGN_IDENTITY` = Apple Distribution |
| `MARKETING_VERSION`, `CURRENT_PROJECT_VERSION` | Same as the main app (a mismatch is rejected on upload) |
| `TARGETED_DEVICE_FAMILY` | 1,2 |
| `SKIP_INSTALL` | YES |

`CouchShipNotify.appex` is added automatically to the main app's "Embed Foundation Extensions"; check that it is there.

## 3. Main app entitlements

Add to `CouchShip/CouchShip.entitlements`:

```xml
<key>com.apple.developer.sensitivecontentanalysis.client</key>
<array>
	<string>analysis</string>
</array>
```

## 4. What the server side must provide

- The APNs payload carries `"mutable-content": 1` and a default line (`alert.title`, `alert.body`); `pp` holds only `kind`, `seq` and `ask`, not who sent it.
- `POST /v1/people/notify-token` returns `{notify_token, expires_ms}`; `GET /v1/people/inbox/item?seq=` accepts `Authorization: Bearer <notify_token>` and returns `{seq, server_ms, sealed_by, envelope}` (also accepted when wrapped in an outer `item`; `envelope` may be an object or base64 JSON). **Which request header carries the token was not yet decided on the server when this was written, so it follows Bearer; if the server decides differently, change one line each in `NotificationService.swift` and the Android `PeopleNotify.kt`.**

## 5. To test after building

- A contact's message on the lock screen: the title is the person's name, the body is the original text / [image] / [file] name; if it cannot be decrypted it reads "{name} sent a message".
- With "mute messages" on for that person: no sound (the server does not push in that case anyway; this is a fallback).
- Tapping the notification opens the conversation with them (the extension writes `pp.peer` back into the notification, and `src/push/logic.ts` reads it).
- With "Settings › Privacy & Security › Sensitive Content Warning" turned on, nude images sent by the other person are blurred in the conversation first.
