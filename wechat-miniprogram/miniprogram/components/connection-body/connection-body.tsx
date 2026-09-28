import { useEffect, useState, type ReactNode } from "react";
import { ScrollView, View } from "@tarojs/components";
import Taro from "@tarojs/taro";

/** Keep natural sheet sizing without applying the previous tab's height while
 * the native view measures the next one. Cached heights also make return visits
 * synchronous; content changes are still measured after rendering. */
export function ConnectionBody({ children, layoutKey }: { children: ReactNode; layoutKey: string }) {
  const [heights, setHeights] = useState<Record<string, number>>({});
  const [resizeVersion, setResizeVersion] = useState(0);
  const height = heights[layoutKey];

  useEffect(() => {
    const onResize = () => {
      setHeights({});
      setResizeVersion((version) => version + 1);
    };
    Taro.onWindowResize(onResize);
    return () => Taro.offWindowResize(onResize);
  }, []);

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
          const nextHeight = Math.min(Math.ceil(content.height), Math.max(0, Math.floor(available)));
          setHeights((previous) => previous[layoutKey] === nextHeight
            ? previous
            : { ...previous, [layoutKey]: nextHeight });
        });
      });
    };
    measure();
    return () => {
      cancelled = true;
    };
  }, [children, layoutKey, resizeVersion]);

  return (
    <ScrollView className="connection-body" scrollY style={{ height: height === undefined ? "auto" : `${height}px` }}>
      <View id="connection-body-content" className="connection-body-content">{children}</View>
    </ScrollView>
  );
}
