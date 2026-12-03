import { useEffect, useRef, useState } from "react";

// distance (px) from the bottom past which the scroll-to-bottom button
// shows - see showScrollButton.
const SCROLL_BUTTON_THRESHOLD_PX = 100;

export function useScrollToBottom(sessionId: string | null, messageCount: number) {
  // scroll-to-bottom button, replacing ChatLayout's own default
  // (scrollButton), whose "new messages" state stays shown until clicked
  // even after scrolling back down (its own logic only resets via an
  // explicit dismiss()). Here, visible/label depend only on the current
  // scroll position - no "stuck" state.
  const chatScrollRef = useRef<HTMLDivElement>(null);
  const [showScrollButton, setShowScrollButton] = useState(false);
  const [hasNewMessage, setHasNewMessage] = useState(false);

  useEffect(() => {
    const el = chatScrollRef.current;
    if (!el) return;
    function onScroll() {
      if (!el) return;
      const distanceFromBottom =
        el.scrollHeight - el.scrollTop - el.clientHeight;
      const scrolledUp = distanceFromBottom > SCROLL_BUTTON_THRESHOLD_PX;
      setShowScrollButton(scrolledUp);
      if (!scrolledUp) setHasNewMessage(false);
    }
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
    };
  }, [sessionId]);

  // only flags "new messages" when a message was actually added (not
  // just text accumulating into the last one, see scheduleFlush in
  // sendMessage) while already scrolled up - no point flagging it at the
  // bottom, ChatLayout's follow-scroll keeps us there anyway. Adjusted
  // during render (not in an effect, see McpSettings.tsx), same mechanism
  // as lastConfirmationId above.
  const [lastMessagesLength, setLastMessagesLength] = useState(messageCount);
  if (messageCount !== lastMessagesLength) {
    setLastMessagesLength(messageCount);
    if (showScrollButton) setHasNewMessage(true);
  }

  function scrollToBottom() {
    chatScrollRef.current?.scrollTo({
      top: chatScrollRef.current.scrollHeight,
      behavior: "smooth",
    });
    setHasNewMessage(false);
  }

  return { chatScrollRef, showScrollButton, hasNewMessage, scrollToBottom };
}
