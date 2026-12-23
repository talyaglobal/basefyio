package com.basefyio.app.feature.home

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject

/** The cases of a fixture in apps/mobile/fixtures, which the iOS tests read too. */
internal fun fixtureCases(name: String): List<JsonObject> {
    val text = requireNotNull(HomeViewModelTest::class.java.getResource("/$name.json")).readText()
    return Json.parseToJsonElement(text).jsonArray.map { it.jsonObject }
}
