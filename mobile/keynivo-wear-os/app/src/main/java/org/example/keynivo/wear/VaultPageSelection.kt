package org.example.keynivo.wear

internal fun nearestVaultPage(previousIds: List<String>, currentIds: List<String>, previousPage: Int): Int {
    val currentIndex = currentIds.withIndex().associate { (index, id) -> id to index }
    fun indexAt(oldIndex: Int) = previousIds.getOrNull(oldIndex)?.let(currentIndex::get)

    indexAt(previousPage)?.let { return it }
    for (distance in 1 until previousIds.size) {
        val next = indexAt(previousPage + distance) ?: indexAt(previousPage - distance)
        if (next != null) return next
    }
    return previousPage.coerceIn(0, currentIds.lastIndex.coerceAtLeast(0))
}
