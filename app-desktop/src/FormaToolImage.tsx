import { useState } from "react";

export default function FormaToolImage({ src, onPreviewImage }: { src: string; onPreviewImage?: (src: string) => void }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return (
    <button
      type="button"
      aria-label="Agrandir l’aperçu"
      className="block w-fit max-w-full cursor-zoom-in overflow-hidden rounded-lg border border-line bg-ground"
      onClick={() => {
        onPreviewImage?.(src);
      }}
    >
      <img
        src={src}
        alt="Aperçu rendu par Forma"
        loading="lazy"
        className="block max-h-80 w-auto max-w-full"
        onError={() => {
          setFailed(true);
        }}
      />
    </button>
  );
}
