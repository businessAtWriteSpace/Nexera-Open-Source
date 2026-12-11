package org.example.keynivo.wear

import android.content.Context
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class WatchSyncWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        if (runCatching { WatchRepository.get(applicationContext).refresh() }.getOrDefault(false)) Result.success()
        else Result.retry()
    }

    internal companion object {
        private const val Periodic = "keynivo-wear-cloud-periodic"
        private const val Immediate = "keynivo-wear-cloud-refresh"
        private val connected = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

        fun reconcile(context: Context, paired: Boolean, immediate: Boolean) {
            val manager = WorkManager.getInstance(context)
            if (paired) {
                manager.enqueueUniquePeriodicWork(Periodic, ExistingPeriodicWorkPolicy.KEEP,
                    PeriodicWorkRequestBuilder<WatchSyncWorker>(15, TimeUnit.MINUTES).setConstraints(connected).build())
            } else {
                manager.cancelUniqueWork(Periodic)
            }
            if (immediate) manager.enqueueUniqueWork(Immediate, ExistingWorkPolicy.APPEND_OR_REPLACE,
                OneTimeWorkRequestBuilder<WatchSyncWorker>().setConstraints(connected).build())
        }
    }
}
