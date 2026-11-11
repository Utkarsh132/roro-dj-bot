/**
 * SVG filters for the wordmark.
 *
 * Rendered once into a zero-size SVG. Filters are referenced by id from CSS
 * (`filter: url(#roro-melt)`), so the element only has to exist somewhere in
 * the document — it does not have to be near what it affects, and it must not
 * take up space.
 *
 * ## Why displacement rather than blur
 *
 * Blur removes detail evenly in every direction; melting does not. Melting
 * *moves* material, mostly downward, by different amounts in different places.
 * That is what `feDisplacementMap` does: it reads a noise field and pushes each
 * pixel according to it. Given more scale on the vertical channel than the
 * horizontal, the result sags and runs — the asymmetry is the whole difference
 * between melting and wobbling, and blur cannot produce it at any strength.
 *
 * ## Three strengths, not one animated one
 *
 * `scale` on a displacement map can be animated, but browsers re-render the
 * whole filter chain on each change and it stutters visibly at the sizes used
 * here. Three fixed filters that CSS switches between are cheaper and smoother:
 * the browser can cache each, and the transition between them is a discrete
 * swap during motion that already covers it.
 *
 * The noise itself still animates via SMIL, which is what makes the distortion
 * crawl rather than sit still. CSS cannot do that — `baseFrequency` is not a
 * CSS property.
 */

function MeltNoise({ id, seed }: { id: string; seed: number }) {
  return (
    <feTurbulence
      type="fractalNoise"
      // Low frequency across, higher down: broad horizontal shapes that vary
      // quickly as they descend, which is how a run of melt reads.
      baseFrequency="0.007 0.019"
      numOctaves={3}
      seed={seed}
      result={id}
    >
      <animate
        attributeName="baseFrequency"
        dur="13s"
        values="0.007 0.019; 0.013 0.030; 0.005 0.016; 0.007 0.019"
        repeatCount="indefinite"
      />
    </feTurbulence>
  )
}

export function LogoFilters() {
  return (
    <svg
      aria-hidden
      focusable="false"
      width="0"
      height="0"
      style={{ position: 'absolute', width: 0, height: 0, overflow: 'hidden' }}
    >
      <defs>
        {/* Generous filter regions: displacement pushes pixels outside the
            element's own box, and anything beyond the region is clipped — which
            would shear the drips flat at the boundary. */}
        <filter id="roro-melt-light" x="-30%" y="-30%" width="160%" height="200%">
          <MeltNoise id="n1" seed={7} />
          <feDisplacementMap
            in="SourceGraphic"
            in2="n1"
            scale={6}
            xChannelSelector="R"
            yChannelSelector="G"
          />
        </filter>

        <filter id="roro-melt" x="-40%" y="-40%" width="180%" height="240%">
          <MeltNoise id="n2" seed={19} />
          <feDisplacementMap
            in="SourceGraphic"
            in2="n2"
            scale={16}
            xChannelSelector="R"
            yChannelSelector="G"
          />
        </filter>

        <filter id="roro-melt-heavy" x="-50%" y="-50%" width="200%" height="300%">
          <MeltNoise id="n3" seed={31} />
          <feDisplacementMap
            in="SourceGraphic"
            in2="n3"
            scale={30}
            xChannelSelector="R"
            yChannelSelector="G"
          />
        </filter>

        {/* Flame: finer, faster noise than the melt. Fire is turbulent at a
            smaller scale and moves at a different rate from what it consumes,
            so sharing the melt's field would make the two read as one effect. */}
        <filter id="roro-flame" x="-40%" y="-60%" width="180%" height="260%">
          <feTurbulence
            type="fractalNoise"
            baseFrequency="0.028 0.055"
            numOctaves={2}
            seed={5}
            result="flameNoise"
          >
            <animate
              attributeName="baseFrequency"
              dur="1.8s"
              values="0.028 0.055; 0.045 0.085; 0.022 0.042; 0.028 0.055"
              repeatCount="indefinite"
            />
            <animate attributeName="seed" dur="3.1s" values="5; 23; 11; 5" repeatCount="indefinite" />
          </feTurbulence>
          <feDisplacementMap
            in="SourceGraphic"
            in2="flameNoise"
            scale={11}
            xChannelSelector="R"
            yChannelSelector="G"
          />
        </filter>
      </defs>
    </svg>
  )
}
