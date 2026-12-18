// What a request's notification says on the lock screen and whether it makes a sound.
// Same as AskNotice in src/people/askNotice.ts and ios/CouchShipNotify/NotificationService.swift; change one, change all three;
// those two were tested against the same table, docs/protocol/notify-cases.zh-CN.json; this one has no unit test yet (the Android project has no unit tests wired up, and the machine it was written on had no Java). [Not compiled, not tested on a device]
package com.contrarian.couchship.people

import org.json.JSONArray
import org.json.JSONObject

data class AskNoticeOut(val title: String, val body: String, val quiet: Boolean)

object AskNotice {
  private val KINDS = mapOf(
    "ask_wait_accept" to "nAccept", "ask_done_wait_deliver" to "nDone", "ask_project_unsure" to "nProject", "ask_mismatch" to "nMismatch",
    "ask_ask_first" to "nFirst", "ask_draft_ready" to "nReady", "ask_their_question" to "nTheirs", "due_soon" to "nDue", "ask_revised" to "nRevised",
  )
  private val MARK = Regex("\\{(\\w+)\\}")

  private fun str(v: Any?): String = (v as? String ?: "").trim().replace(Regex("\\s+"), " ")
  private fun cut(s: String, n: Int): String {
    if (s.codePointCount(0, s.length) <= n) return s
    return s.substring(0, s.offsetByCodePoints(0, n - 1)) + "…"
  }
  private fun rows(a: JSONArray?): List<JSONObject> = (0 until (a?.length() ?: 0)).mapNotNull { a!!.optJSONObject(it) }

  /** Fill everything in one pass: text that itself contains something like {title} is not treated as a template again */
  fun fill(t: String, v: Map<String, String>): String = MARK.replace(t) { m -> v[m.groupValues[1]] ?: m.value }

  fun of(p: JSONObject, me: String, name: String, tier: String, ask: JSONObject?, s: JSONObject): AskNoticeOut? {
    val title = cut(str(p.opt("title")).ifEmpty { str(ask?.opt("t")) }, 60)
    fun w(k: String, vararg v: Pair<String, String>) = fill(s.optString(k), mapOf("name" to name, "title" to title) + v)
    fun out(t: String, b: String, quiet: Boolean = false) = AskNoticeOut(t, cut(b, 200), quiet)
    val type = str(p.opt("type"))

    // A card from my own computer: the computer already wrote the text, the title follows the kind
    if (type == "self.notice") {
      val line = str(p.opt("line"))
      if (p.opt("done") == true || (title.isEmpty() && line.isEmpty())) return null
      return out(KINDS[str(p.opt("kind"))]?.let { w(it) } ?: title.ifEmpty { name }, line)
    }
    if (type == "ask.brief") {
      if (title.isEmpty()) return null
      // Two tiers of clone reception: the clone reads first and delivers quietly; if it really needs my decision after reading, the computer sends another card and it sounds
      return if (tier == "receive" || tier == "receive_work") out(w("briefClone"), title, true) else out(w("brief"), title)
    }
    // Unknown which request this is: do not invent a request name
    if (title.isEmpty()) return if (s.has("other")) out(w("other"), w("otherBody"), type == "ask.accept" || type == "ask.escalate") else null
    val items = rows(p.optJSONArray("items"))
    return when (type) {
      "ask.deliver" -> {
        val must = items.filter { it.optString("result") != "moved" }
        val n = must.count { it.optString("result") == "done" }
        val m = must.size - n
        val head = when (ask?.optString("m")) { "awaiting_evidence" -> "checked"; "rejected" -> "fixed"; else -> "deliver" }
        out(w(head), if (must.isEmpty()) w("toReview") else if (m > 0) w("someUnknown", "n" to "$n", "m" to "$m") else w("allDone", "n" to "$n"))
      }
      "ask.review" -> {
        fun why(v: String) = str(items.firstOrNull { it.optString("verdict") == v && str(it.opt("note")).isNotEmpty() }?.opt("note"))
        when (str(p.opt("outcome"))) {
          "accept" -> out(w("accept"), w("acceptBody"))
          "accept_partial" -> out(w("partial"), w("partialBody", "m" to "${maxOf(1, items.count { it.optString("verdict") == "moved" })}"))
          "needs_evidence" -> out(w("evidence"), why("need_proof").ifEmpty { str(p.opt("note")) })
          "reject" -> out(w("reject"), str(p.opt("note")).ifEmpty { why("not_done") })
          else -> out(w("other"), w("otherBody"))
        }
      }
      "ask.revise" -> {
        val ch = rows(p.optJSONArray("changes")).firstOrNull { str(it.opt("to")).isNotEmpty() || str(it.opt("from")).isNotEmpty() }
          ?: return out(w("revise"), w("reviseBody"))
        val from = cut(str(ch.opt("from")), 60)
        val to = cut(str(ch.opt("to")), 80)
        val id = ch.optString("item_id", "")
        val known = if (id.isEmpty()) 0 else ask?.optJSONObject("n")?.optInt(id, 0) ?: 0
        val n = if (known > 0 || id.isEmpty()) known else items.indexOfFirst { it.optString("item_id") == id } + 1
        // Recorded from what I just said myself (written by the other side's computer for me): I know, deliver quietly
        val mine = me.isNotEmpty() && p.optString("source_account", "") == me
        out(w(if (mine) "nRevised" else "revise"), if (to.isEmpty()) w("reviseBody") else if (from.isEmpty()) to else if (n > 0) w("reviseItem", "n" to "$n", "from" to from, "to" to to) else w("reviseField", "from" to from, "to" to to), mine)
      }
      "ask.cancel" -> out(w("cancel"), if (ask?.has("w") == true) w("cancelWorking") else str(p.opt("note")).ifEmpty { w("cancelBody") })
      "ask.decline" -> out(w("decline"), str(p.opt("reason")).ifEmpty { w("noReason") })
      "ask.giveup" -> out(w("giveup"), str(p.opt("note")).ifEmpty { w("noReason") })
      "ask.question" -> out(w("question"), str(p.opt("text")).ifEmpty { title })
      "ask.escalate" -> out(w("escalate"), w("escalateBody"), true)
      "ask.accept" -> out(w("accepted"), w("acceptedBody"), true)
      else -> out(w("other"), w("otherBody"))
    }
  }
}
