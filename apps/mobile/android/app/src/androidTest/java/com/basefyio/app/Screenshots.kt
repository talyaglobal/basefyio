package com.basefyio.app

import android.os.ParcelFileDescriptor
import android.os.SystemClock
import androidx.test.platform.app.InstrumentationRegistry
import java.io.OutputStream

/**
 * Photographs the screen when the run was started with
 * `-Pandroid.testInstrumentationRunnerArguments.screenshots=light`; the value ends the file name. The files are in
 * /sdcard/Pictures, which outlives the app. Set the appearance with `adb shell cmd uimode night yes|no` first.
 */
internal fun screenshot(name: String) {
    val suffix = InstrumentationRegistry.getArguments().getString("screenshots") ?: return
    SystemClock.sleep(1_000)
    val output = InstrumentationRegistry.getInstrumentation().uiAutomation
        .executeShellCommand("screencap -p /sdcard/Pictures/$name-$suffix.png")
    // Reading to the end waits for the command.
    ParcelFileDescriptor.AutoCloseInputStream(output).use { it.copyTo(OutputStream.nullOutputStream()) }
}
