// Fetch every so often: the system JobScheduler, one round every half hour, only with a network and enough battery; the exact time is up to the system (fewer runs in battery saver or for apps not opened in a long time).
// When due, run JS in the background (PPBackgroundRefresh, kind=periodic) without opening the UI, and disconnect after fetching. Modeled on React Native's HeadlessJsTaskService;
// that service is not used because Android 8+ forbids starting services in the background, whereas a job can run directly.
package com.contrarian.couchship.background

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import com.facebook.react.ReactApplication
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.jstasks.HeadlessJsTaskEventListener

class RefreshJob : JobService(), HeadlessJsTaskEventListener {
  private var params: JobParameters? = null
  private var tasks: HeadlessJsTaskContext? = null
  private var taskId: Int? = null

  override fun onStartJob(p: JobParameters): Boolean {
    val host = (application as ReactApplication).reactHost ?: return false
    params = p
    val ready = host.currentReactContext
    if (ready != null) {
      run(ready)
      return true
    }
    // The app was already killed by the system: start React Native first
    host.addReactInstanceEventListener(
      object : ReactInstanceEventListener {
        override fun onReactContextInitialized(context: ReactContext) {
          host.removeReactInstanceEventListener(this)
          UiThreadUtil.runOnUiThread { run(context) }
        }
      }
    )
    host.start()
    return true
  }

  private fun run(ctx: ReactContext) {
    if (params == null) return // the system already stopped the job while waiting
    val t = HeadlessJsTaskContext.getInstance(ctx)
    tasks = t
    t.addTaskEventListener(this)
    val data = Arguments.createMap().apply { putString("kind", "periodic") }
    taskId = t.startTask(HeadlessJsTaskConfig("PPBackgroundRefresh", data, 30_000, true))
  }

  override fun onHeadlessJsTaskStart(taskId: Int) = Unit

  override fun onHeadlessJsTaskFinish(taskId: Int) {
    if (taskId != this.taskId) return
    UiThreadUtil.runOnUiThread { done()?.let { jobFinished(it, false) } }
  }

  /** The system stopped the job (network lost, time limit reached): no catch-up run, wait for the next round */
  override fun onStopJob(p: JobParameters): Boolean {
    done()
    return false
  }

  private fun done(): JobParameters? {
    tasks?.removeTaskEventListener(this)
    tasks = null
    return params.also { params = null }
  }

  companion object {
    private const val ID = 26121101
    private const val PERIOD_MS = 30 * 60_000L // same as PERIOD_MS in src/background/plan.ts

    fun schedule(ctx: Context, on: Boolean) {
      val js = ctx.getSystemService(Context.JOB_SCHEDULER_SERVICE) as JobScheduler
      if (!on) return js.cancel(ID)
      if (js.getPendingJob(ID) != null) return // already scheduled, do not restart the timer
      val job =
        JobInfo.Builder(ID, ComponentName(ctx, RefreshJob::class.java))
          .setPeriodic(PERIOD_MS)
          .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
          .apply { if (android.os.Build.VERSION.SDK_INT >= 26) setRequiresBatteryNotLow(true) }
          .build()
      js.schedule(job)
    }
  }
}
