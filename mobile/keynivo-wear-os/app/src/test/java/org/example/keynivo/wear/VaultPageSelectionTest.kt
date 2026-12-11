package org.example.keynivo.wear

import org.junit.Assert.assertEquals
import org.junit.Test

class VaultPageSelectionTest {
    @Test
    fun followsTheDisplayedServiceWhenItMoves() {
        assertEquals(3, nearestVaultPage(listOf("a", "b", "c", "d"), listOf("d", "c", "a", "b"), 1))
        val ids = List(500) { "service-$it" }
        assertEquals(499, nearestVaultPage(ids, ids.reversed(), 0))
    }

    @Test
    fun prefersTheNextSurvivingNeighborAtEqualDistance() {
        assertEquals(0, nearestVaultPage(listOf("a", "b", "c", "d"), listOf("c", "d", "a"), 1))
        assertEquals(0, nearestVaultPage(listOf("a", "b", "c", "d"), listOf("a", "d"), 1))
    }

    @Test
    fun keepsTheClosestSlotWhenTheOldListIsReplaced() {
        assertEquals(1, nearestVaultPage(listOf("a", "b", "c"), listOf("x", "y"), 2))
        assertEquals(0, nearestVaultPage(listOf("a"), emptyList(), 0))
    }
}
