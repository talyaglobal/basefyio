package com.basefyio.app.core.workspace

import com.basefyio.app.core.strings.R as StringsR
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** A fixture in apps/mobile/fixtures, which the iOS tests read too. */
internal fun fixture(name: String): JsonElement =
    Json.parseToJsonElement(requireNotNull(WorkspaceRulesTest::class.java.getResource("/$name.json")).readText())

internal fun fixtureCases(name: String): List<JsonObject> = fixture(name).jsonArray.map { it.jsonObject }

internal fun JsonObject.text(key: String): String = getValue(key).jsonPrimitive.content

/** The English text of a resource, with [args] in its places. Unit tests have no resources of their own. */
internal fun english(id: Int, vararg args: String): String {
    val name = StringsR.string::class.java.fields.single { it.getInt(null) == id }.name
    return args.foldIndexed(strings.getValue(name)) { index, text, arg -> text.replace("%${index + 1}\$s", arg) }
}

private val strings: Map<String, String> by lazy {
    val file = File("../strings/src/main/res/values/strings.xml")
    val items = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(file).getElementsByTagName("string")
    (0 until items.length).associate { items.item(it).attributes.getNamedItem("name").nodeValue to items.item(it).textContent }
}
