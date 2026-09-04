import { useEffect, useState, type ReactNode } from "react";
import { ScrollView, View } from "@tarojs/components";
import Taro from "@tarojs/taro";

/** WeChat ScrollView needs a pixel height to scroll. Measure its natural content
 * after each render instead of fixing the Wi-Fi sheet to a viewport fraction. */
export function ConnectionBody({ children }: { children: ReactNode }) {
  const [height, setHeight] = useState<number>();

  useEffect(() => {
    let cancelled = false;
    const measure = () => {
      void Taro.nextTick(() => {
        if (cancelled) return;
        const query = Taro.createSelectorQuery();
        query.select("#connection-body-content").boundingClientRect();
        query.select(".connection-modal").boundingClientRect();
        query.select(".connection-body").boundingClientRect();
        query.exec((rects) => {
          if (cancelled) return;
          const [content, modal, body] = rects as Array<{ height: number; top: number } | null>;
          if (!content || !modal || !body) return;
          const available = Taro.getWindowInfo().windowHeight * 0.92 - (body.top - modal.top);
          setHeight(Math.min(Math.ceil(content.height), Math.max(0, Math.floor(available))));
        });
      });
    };
    measure();
    Taro.onWindowResize(measure);
    return () => {
      cancelled = true;
      Taro.offWindowResize(measure);
    };
  }, [children]);

  return (
    <ScrollView className="connection-body" scrollY style={{ height: height === undefined ? "auto" : `${height}px` }}>
      <View id="connection-body-content" className="connection-body-content">{children}</View>
    </ScrollView>
  );
}
