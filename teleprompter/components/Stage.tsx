import { memo, type RefObject } from "react";
import type { Settings } from "@/lib/script";

type Props = Pick<Settings, "size" | "mirror" | "reverse"> & {
  paragraphs: string[][];
  playing: boolean;
  label: string;
  scrollerRef: RefObject<HTMLDivElement | null>;
  textRef: RefObject<HTMLDivElement | null>;
  onClick?: () => void;
};

/** The black screen itself: scrolling text and the marks that show the reading line. */
export const Stage = memo(function Stage({
  paragraphs, size, mirror, reverse, playing, label, scrollerRef, textRef, onClick,
}: Props) {
  let index = 0;
  return (
    <div className="stage" data-playing={playing} style={{ transform: `scale(${mirror ? -1 : 1}, ${reverse ? -1 : 1})` }}>
      <div className="scroller" ref={scrollerRef} tabIndex={0} role="region" aria-label={label} onClick={onClick}>
        <div className="script" ref={textRef} style={{ fontSize: size }} dir="auto">
          {paragraphs.map((sentences, p) => (
            <p key={p}>
              {sentences.map((sentence) => (
                <span key={index} data-sentence={index++}>{sentence}</span>
              ))}
            </p>
          ))}
        </div>
      </div>
      <i className="mark mark-left" aria-hidden />
      <i className="mark mark-right" aria-hidden />
    </div>
  );
});
