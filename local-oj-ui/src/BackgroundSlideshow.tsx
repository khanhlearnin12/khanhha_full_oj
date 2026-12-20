import { useEffect, useState } from "react";

const IMAGES = [
  "/bg/icpc_cover.jpeg",
  "/bg/ICPC-contest.png",
  "/bg/icpc-logo.png",
  "/bg/Newsbtye-SOC-11.avif",
  "/bg/Your-paragraph-text.png",
];

export default function BackgroundSlideshow({
  intervalMs = 10000,
  opacity = 0.33,
}: {
  intervalMs?: number;
  opacity?: number;
}) {
  const [index, setIndex] = useState(0);

  useEffect(() => {
    if (IMAGES.length <= 1) return;
    const id = window.setInterval(() => {
      setIndex((i) => (i + 1) % IMAGES.length);
    }, intervalMs);
    return () => window.clearInterval(id);
  }, [intervalMs]);

  return (
    <div className="bg-slideshow" aria-hidden="true">
      {IMAGES.map((src, i) => (
        <div
          key={src}
          className={`bg-slide ${i === index ? "active" : ""}`}
          style={{ backgroundImage: `url("${src}")`, opacity: i === index ? opacity : 0 }}
        />
      ))}
      <div className="bg-overlay" />
    </div>
  );
}
