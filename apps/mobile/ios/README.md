# basefyio for iOS

The native iOS and iPadOS app, written in SwiftUI. This is the first skeleton: four tabs and the live platform
status. Sign-in is not built yet.

| Path | Contents |
|---|---|
| `project.yml` | [XcodeGen](https://github.com/yonaskolb/XcodeGen) spec. The `.xcodeproj` is generated and never committed |
| `App/` | The `Basefyio` app target: screens, String Catalog, assets |
| `Packages/BasefyioKit` | API client, models and screen state. No UI; also builds on macOS |
| `Packages/BasefyioUI` | Colour tokens and shared views |
| `UITests/` | Launch test |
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
newest released Xcode, runs the unit and UI tests on an iPhone simulator, then launches the app and photographs the
Home tab (iPhone light and dark, iPad light). Download the results from the run page, or:

```sh
gh run download <run id> -n screenshots
```

Builds are unsigned and the workflow uses no secrets.

## Conventions

- User-facing text is English in the code and listed in `App/Localizable.xcstrings`.
- Colours come from `packages/ui/tokens.json`; `Theme.swift` mirrors them by hand for now.
- Accessibility identifiers (`tab.home`, `home.status.card`, …) are shared with the Android app. Do not rename them
  on one platform only.
