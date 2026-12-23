# basefyio for iOS

The native iOS and iPadOS app, written in SwiftUI: sign-in, four tabs, the project screen and the account.

| Path | Contents |
|---|---|
| `project.yml` | [XcodeGen](https://github.com/yonaskolb/XcodeGen) spec. The `.xcodeproj` is generated and never committed |
| `App/` | The `Basefyio` app target: screens, String Catalog, assets |
| `Packages/BasefyioKit` | API client, session, sign-in, models, screen state and the generated `Strings`. No UI; also builds on macOS |
| `Packages/BasefyioUI` | Generated colour tokens and shared views |
| `UITests/` | Launch, status card states, signing in and out; `ScreenTests` has the screens with the data of the demo mode |
| `scripts/` | Helpers the CI workflow uses |

Deployment target iOS 26.0, Swift 6 language mode, no third-party dependencies.

## Build and run

Needs a Mac with Xcode 27 (macOS 26.6 or later).

```sh
brew install xcodegen
cd apps/mobile/ios
xcodegen generate
open Basefyio.xcodeproj   # choose a simulator, then Run
```

From the command line:

```sh
xcodebuild test -project Basefyio.xcodeproj -scheme Basefyio \
  -destination 'platform=iOS Simulator,name=iPhone 18 Pro' CODE_SIGN_IDENTITY=-
```

The ad-hoc signature is needed: without one the simulator refuses the Keychain.

Run `xcodegen generate` again after adding, moving or deleting files.

Without Xcode, the Command Line Tools can still test the logic: `cd Packages/BasefyioKit && swift test`. A release build refuses the
custom scheme of the sign-in; `swift test -c release -Xswiftc -enable-testing` checks that.

## Sign-in

| File | Contents |
|---|---|
| `BasefyioKit/MobileAPI.swift` | Every path and shape of the API |
| `BasefyioKit/SignInCallback.swift` | Everything about the address at which the browser hands the sign-in back |
| `BasefyioKit/Session.swift`, `SessionModel.swift` | Tokens and refresh; what the screens show |
| `App/SignIn/SignInBrowser.swift` | The system browser sheet |

To use a server on this Mac, start a debug build with the launch arguments
`-apiURL http://localhost:4000/api -dashboardURL http://localhost:3000`.

## CI

`.github/workflows/mobile-ios.yml` runs when these files change. It uses GitHub's `xcode-27` runner, selects the
newest released Xcode, checks the generated String Catalog, runs the unit and UI tests on an iPhone simulator, compiles
the release build, then photographs the first screen; the UI tests add the other screens in light and dark. The iPad
screenshot is slow and runs on `main` only. Download the results from the run page, or:

```sh
gh run download <run id> -n screenshots
```

Builds are unsigned and the workflow uses no secrets.

## Conventions

Shared with the Android app and described in [`../README.md`](../README.md): text, colours, fixtures, the rules of the
status card and the accessibility identifiers.

- Text: `Text(Strings.homeStatusTitle)`, never a literal. `App/Localizable.xcstrings` and `Strings.swift` are generated.
- Colours: `Theme.surface`, never a hex value. `ThemeTokens.swift` and the two colour sets in `App/Assets.xcassets` are
  generated.
- Debug builds accept `-statusScript ok,fail` as launch arguments and answer the status request from that script. The
  UI tests use it to show failures. `-sessionScript signIn` replaces the server, the browser and the storage of the
  session; the names are in `App/SessionScript.swift`. `-demo data` starts the [demo mode](../README.md#demo-mode).
