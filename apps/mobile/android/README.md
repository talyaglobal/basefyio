# basefyio for Android

Native companion app (Kotlin, Jetpack Compose, Material 3): sign-in, four destinations (Home, Inbox,
Usage, Account) and the project screen. Usage is not built yet.

## Modules

| Module | Content |
|---|---|
| `:app` | Activity, adaptive navigation (bottom bar or rail), sign-in and account screens, launcher icon |
| `:core:network` | Retrofit + OkHttp + kotlinx.serialization client, `X-Basefyio-Client` header |
| `:core:session` | Encrypted storage, refresh, the state of sign-in, account and sign-out |
| `:core:design` | Generated colour tokens, the Material scheme made from them, fonts, icons, shared surfaces |
| `:core:workspace` | Projects, usage and notices of a team: loading, rules, wording, state icons |
| `:core:strings` | Generated text resources, nothing else |
| `:feature:home` | Home, with the chart of the platform status (Vico) |
| `:feature:project`, `:feature:inbox` | The project screen, the inbox |

Retrofit + OkHttp (not Ktor) because the API client will be generated from the mobile OpenAPI
contract with OpenAPI Generator, which targets that stack.

Versions live in `gradle/libs.versions.toml`. `compileSdk` is 37.1 because Compose 1.13 and
Material 3 1.5 require it; `targetSdk` stays 36, so runtime behaviour is that of Android 16.
AGP and Gradle are held at the newest pair that the Kotlin Gradle plugin lists as supported.

## Environment (macOS, Apple silicon)

```sh
brew install openjdk@21
brew install --cask android-commandlinetools   # provides sdkmanager

export JAVA_HOME=/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home
export ANDROID_HOME="$HOME/Library/Android/sdk"
export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"

sdkmanager --sdk_root="$ANDROID_HOME" --licenses
sdkmanager --sdk_root="$ANDROID_HOME" "cmdline-tools;latest" "platform-tools" "emulator" \
  "platforms;android-36" "platforms;android-37.1" "build-tools;36.0.0" \
  "system-images;android-36;google_apis;arm64-v8a"

echo "sdk.dir=$ANDROID_HOME" > local.properties   # not committed
```

## Build and test

Run from `apps/mobile/android`.

```sh
./gradlew :app:assembleDebug testDebugUnitTest :app:lintDebug
./gradlew :app:connectedDebugAndroidTest   # needs a running emulator or device
```

`NavigationTest` starts the real app; `SessionFlowTest` signs in and out against a server on the device,
with only the browser replaced; `StatusCardTest` uses scripted answers; `ScreenTest` uses the demo mode
([../README.md](../README.md#demo-mode)). The run uninstalls the app when it
finishes. `Screenshots.kt` says how to photograph the screens during the run.

## Sign-in

| File | Contents |
|---|---|
| `core/network/…/BasefyioApi.kt` | Every path and shape of the API |
| `core/session/…/SignInCallback.kt` | The address at which the browser hands the sign-in back; the manifests repeat it in their intent filters |
| `core/session/…/Session.kt`, `SessionModel.kt` | Tokens and refresh; what the screens show |
| `app/…/AuthTabBrowser.kt` | The system browser: an Auth Tab, or a Custom Tab where the browser has none |

A debug build can use a server on this machine:

```sh
./gradlew :app:installDebug -Pbasefyio.apiUrl=http://10.0.2.2:4000/api/ \
  -Pbasefyio.dashboardUrl=http://10.0.2.2:3000
```

## Run on an emulator

```sh
avdmanager create avd -n basefyio_api36 -d pixel_9 \
  -k "system-images;android-36;google_apis;arm64-v8a"          # once
emulator -avd basefyio_api36 &                                  # add -no-window for headless
adb wait-for-device
./gradlew :app:installDebug
adb shell am start -n com.basefyio.app/.MainActivity
adb emu kill                                                    # when done
```

## Shared with the iOS app

Text, colours, fixtures, the rules of the status card and the accessibility identifiers (test tags):
see [`../README.md`](../README.md).

- Text: `import com.basefyio.app.core.strings.R as StringsR`, then
  `stringResource(StringsR.string.home_status_title)`. Keep that alias: the usage check looks for it.
- Colours: `MaterialTheme.colorScheme`, or `LocalColorTokens.current` for the status tones.
  `Tokens.kt` and the app's `colors.xml` files are generated.

## Not final

- The launcher icon is temporary (the brand mark on plain cobalt); the real icon comes in the
  design stage.
- Release builds are minified and unsigned: signing and store upload are not set up.
