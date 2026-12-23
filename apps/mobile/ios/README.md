# basefyio for iOS

The native iOS and iPadOS app, written in SwiftUI. This is the first skeleton: four tabs and the live platform
status. Sign-in is not built yet.

| Path | Contents |
|---|---|
| `project.yml` | [XcodeGen](https://github.com/yonaskolb/XcodeGen) spec. The `.xcodeproj` is generated and never committed |
| `App/` | The `Basefyio` app target: screens, String Catalog, assets |
| `Packages/BasefyioKit` | API client, models, screen state and the generated `Strings`. No UI; also builds on macOS |
| `Packages/BasefyioUI` | Generated colour tokens and shared views |
| `UITests/` | Launch, status card states, signed-out tabs |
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
  -destination 'platform=iOS Simulator,name=iPhone 18 Pro' CODE_SIGNING_ALLOWED=NO
```

Run `xcodegen generate` again after adding, moving or deleting files.

Without Xcode, the Command Line Tools can still test the logic: `cd Packages/BasefyioKit && swift test`.

## CI

`.github/workflows/mobile-ios.yml` runs when these files change. It uses GitHub's `xcode-27` runner, selects the
newest released Xcode, checks the generated String Catalog, runs the unit and UI tests on an iPhone simulator, then
photographs the Home tab in light and dark; the UI tests add the failure states. The iPad screenshot is slow and runs
on `main` only. Download the results from the run page, or:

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
  UI tests use it to show failures.
