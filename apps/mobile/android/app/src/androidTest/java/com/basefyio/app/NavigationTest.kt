package com.basefyio.app

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertTextEquals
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
        mapOf(
            "tab.inbox" to "Sign in to see your notifications",
            "tab.usage" to "Sign in to see your plan and usage",
            "tab.account" to "Sign in to see your account and team",
        ).forEach { (tab, text) ->
            compose.onNodeWithTag(tab).performClick()
            compose.onNodeWithText(text).assertIsDisplayed()
            compose.onNodeWithText("Sign-in is not available in this version yet.").assertIsDisplayed()
        }
        compose.onNodeWithTag("account.version").assertTextEquals("Version 0.1.0 (1)")
    }
}
