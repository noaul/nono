package com.noaul.nono.capture

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import com.noaul.nono.SharedLink
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class PendingCaptureStoreTest {
    @Test fun survivesRecreationExpiresAndOnlyMatchingAckClears() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val prefs = context.getSharedPreferences("capture-test", Context.MODE_PRIVATE)
        prefs.edit().clear().commit()
        var now = 1000L
        val store = PendingCaptureStore(prefs) { now }
        val first = store.save(SharedLink("https://example.com/private", "标题"))
        assertEquals(first, PendingCaptureStore(prefs) { now }.get())
        assertFalse(store.acknowledge("old-request"))
        assertEquals(first, store.get())
        now += 24 * 60 * 60 * 1000L
        assertNull(store.get())
        val next = store.save(SharedLink("https://example.com/next", null))
        assertFalse(store.acknowledge(first.requestId))
        assertTrue(store.acknowledge(next.requestId))
        assertNull(store.get())
    }

    @Test fun eachShareKeepsItsFirstConfirmedSpaceAcrossRetriesAndRecreation() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val prefs = context.getSharedPreferences("capture-space-test", Context.MODE_PRIVATE)
        prefs.edit().clear().commit()
        val store = PendingCaptureStore(prefs)
        val initial = store.save(SharedLink("https://example.com/first", null))

        assertNull(initial.spaceId)
        assertNull(store.pinSpace("earlier-request", 3))
        assertEquals(12, store.pinSpace(initial.requestId, 12)?.spaceId)
        val reopened = PendingCaptureStore(prefs)
        assertEquals(12, reopened.pinSpace(initial.requestId, 4)?.spaceId)
        assertEquals(12, reopened.get()?.spaceId)

        val next = store.save(SharedLink("https://example.com/next", null))
        assertNull(next.spaceId)
        assertNull(store.pinSpace(initial.requestId, 8))
        assertEquals(8, store.pinSpace(next.requestId, 8)?.spaceId)
    }

    @Test fun loadsOnlyActiveSpacesFromTheServerEnvelope() {
        val spaces = parseCaptureSpaces("""{"code":0,"data":{"items":[
            {"id":3,"name":"Home","slug":"home","isDefault":true,"archived":false},
            {"id":4,"name":"Work","slug":"work","isDefault":false,"archived":false},
            {"id":5,"name":"Archive","slug":"archive","isDefault":false,"archived":true}
        ]}}""")
        assertEquals(listOf(CaptureSpace(3, "Home", "home", true), CaptureSpace(4, "Work", "work", false)), spaces)
    }
}
