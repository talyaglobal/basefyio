package com.basefyio.app

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** The app as a user gets it, with nothing replaced. */
@RunWith(AndroidJUnit4::class)
class NavigationTest {
    @get:Rule val compose = createAndroidComposeRule<MainActivity>()

    @Test
    fun aLaunchWithoutASessionShowsTheSignInScreen() {
        compose.waitUntil(10_000) { compose.onAllNodesWithTagCount("signIn.signIn") == 1 }
        compose.onNodeWithTag("signIn.signIn").assertIsDisplayed()
        compose.onNodeWithTag("signIn.createAccount").assertIsDisplayed()
        compose.onNodeWithTag("tab.home").assertDoesNotExist()
    }
}
