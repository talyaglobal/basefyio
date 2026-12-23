package com.basefyio.app

import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag

internal fun ComposeTestRule.onAllNodesWithTagCount(tag: String): Int =
    onAllNodesWithTag(tag).fetchSemanticsNodes().size

/** Waits for the network and the storage, which Compose does not know about. */
internal fun ComposeTestRule.awaitTag(tag: String): SemanticsNodeInteraction {
    waitUntil(10_000) { onAllNodesWithTagCount(tag) == 1 }
    return onNodeWithTag(tag).assertIsDisplayed()
}
