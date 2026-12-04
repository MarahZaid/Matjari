# Directory cover assets

This directory contains 36 fictional, AI-generated, photorealistic fallback covers: four each for Books, Fashion, Home & Living, Electronics, Beauty, Accessories, Sports, Food & Grocery, and Other. The built-in image generation tool produced the images for this project. Each is a 720 × 405 (16:9) optimized WebP.

The gallery uses a minimalist editorial direction: soft natural light, gentle shadows, muted category-appropriate colors, a few selected objects, generous negative space, and a quiet lower area for the separately rendered store name and monogram. The prompts requested no text, logos, watermarks, people, or crowded shelves.

The scenes include books and reading objects; individual clothing pieces; furniture and homewares; electronics; skincare and beauty items; bags and accessories; sports gear; food and pantry items; and everyday general goods. The four compositions in each category are distinct.

`src/components/storeCoverGallery.js` maps categories to these local assets and assigns a fallback deterministically from the store ID. `StoreCover` prefers an uploaded cover when one is available. Fallback image bytes are bundled once and are not duplicated in database records. Store branding and text are rendered separately, not baked into these images. The older SVG illustrations are no longer referenced by the fallback selector.
