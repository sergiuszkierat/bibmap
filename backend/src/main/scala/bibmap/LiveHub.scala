package bibmap

import ox.channels.Channel

import java.util.concurrent.ConcurrentHashMap

/** Fans out new positions to every connected map (WebSocket). A slow map drops updates instead of blocking the phones. */
class LiveHub:
  private val subscribers = ConcurrentHashMap.newKeySet[Channel[LivePosition]]()

  def subscribe(): Channel[LivePosition] =
    val ch = Channel.buffered[LivePosition](256)
    subscribers.add(ch)
    ch

  def unsubscribe(ch: Channel[LivePosition]): Unit =
    subscribers.remove(ch)
    ch.doneOrClosed(): Unit

  def publish(p: LivePosition): Unit =
    subscribers.forEach(ch => ch.trySendOrClosed(p): Unit)

  def subscriberCount: Int = subscribers.size
