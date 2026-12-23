# basefyio for Android

Native companion app (Kotlin, Jetpack Compose, Material 3). This is the first skeleton: four
destinations (Home, Inbox, Usage, Account), a live "Platform status" card on Home, and signed-out
states on the other three. Sign-in arrives with the mobile backend.

## Modules

| Module | Content |
|---|---|
| `:app` | Activity, adaptive navigation (bottom bar or rail), signed-out screens, launcher icon |
| `:core:network` | Retrofit + OkHttp + kotlinx.serialization client, `X-Basefyio-Client` header |
| `:core:design` | Brand colour scheme (light and dark), status colours, shared empty state |
| `:feature:home` | Home screen and its ViewModel |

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

The instrumented test starts the real app, so it makes one request to the public status endpoint.
It uninstalls the app when it finishes.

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

## Not final

- The launcher icon is temporary (the brand mark on plain cobalt); the real icon comes in the
  design stage.
- Colours in `core/design` are copied from `packages/ui/tokens.json`; the design stage generates
  them.
- Strings are English in `res/values/strings.xml`; translations are added later.
- Release builds are minified and unsigned: signing and store upload are not set up.
