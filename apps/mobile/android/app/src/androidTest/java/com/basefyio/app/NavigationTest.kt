package com.basefyio.app

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

@RunWith(AndroidJUnit4::class)
class NavigationTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun appLaunchesWithFourDestinations() {
        listOf("tab.home", "tab.inbox", "tab.usage", "tab.account").forEach {
            compose.onNodeWithTag(it).assertIsDisplayed()
        }
        compose.onNodeWithTag("tab.home").assertIsSelected()
        compose.onNodeWithTag("home.status.card").assertIsDisplayed()
    }

    @Test
    fun signedOutDestinationsSaySo() {
        compose.onNodeWithTag("tab.inbox").performClick()
        compose.onNodeWithText("Sign in to see your notifications").assertIsDisplayed()

        compose.onNodeWithTag("tab.account").performClick()
        compose.onNodeWithText("Version 0.1.0 (build 1)").assertIsDisplayed()
    }
}
