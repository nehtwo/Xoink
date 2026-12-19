# Xoink

Xoink is a Chrome extension for downloading X post media and exporting whole posts. It requires Chrome 120 or newer.

## Install

1. Extract the release ZIP.
2. Open `chrome://extensions` in Chrome and turn on **Developer mode**.
3. Click **Load unpacked** and select the extracted **`Xoink/extension`** folder that contains `manifest.json`.
4. Open Chrome’s Extensions menu and pin **Xoink** if you want it on your toolbar.

## Download media

Click the **Xoink** wordmark in the upper-right of a post header, just to the left of X’s own post controls. The menu enables the actions that apply to the post.

- **Download Image** saves the original photos.
- **Download Video** saves the direct video or animation as an MP4.
- **Download GIF** saves the GIF attachment by itself. Xoink converts MP4-backed GIFs locally.
- **Download Audio** extracts the video’s audio as an MP3. Keep the converter tab open until the download starts. Silent clips and clips with no decodable audio show an error.
- **Download Post** saves a PNG of the whole post.
- **Copy Post** puts that PNG on the clipboard for pasting. On video posts, the image includes the video preview.
- **Download Post (GIF)** opens the clip editor for animated posts. Set a start and end, preview the cut, and save a whole-post GIF with up to 20 seconds of silent motion. The default selection is the first 12 seconds or the full video when shorter. The same time range applies to every video in a post, and shorter videos hold their last frame. Still posts export as a single-frame GIF.

You can also right-click a post to open the same menu. Hold **Shift** while right-clicking to use the page’s regular menu.

You can also use the toolbar popup to see every attachment on a post. On a timeline, pick a visible media post from **Posts on this page**, or paste an `x.com` or `twitter.com` post link into the popup.

When updating an unpacked installation, replace the installed files, click **Reload** on the extension card in `chrome://extensions`, and refresh your open X tabs.

## Convert a video to GIF

On X, open the Xoink menu on a video post and choose **Convert to GIF**. This opens the trim editor with the video ready to preview. **Download Video** and **Convert to GIF** can use video sources X provides before playback. The toolbar popup also offers **Convert to GIF** beside each video result. X video sources up to 64 MiB are supported, and only the GIF is saved.

Open **Video to GIF** in the Xoink popup and choose a video from your device. Set the start and end with the sliders or enter times in seconds. Use **Preview clip** to check the cut, then click **Download GIF**. You can select up to 20 seconds from a longer video. The export uses **Settings → GIF quality** and runs locally in Chrome.

Video-to-GIF conversion matches the frame’s colors to its GIF palette. Higher quality settings use color dithering to smooth gradients.

## Appearance

Choose Monochrome, Blue Screen, Terminal, Radiation, or Paper under **Settings → Theme**. Xoink remembers the choice locally and uses it in the popup, GIF exporter, and on-post wordmark. The masthead pairs a pixel rendering of the X logo with Jacquard 24 lettering and an original dithered arch. Body text uses bundled IBM Plex Mono. [X Brand Toolkit](https://about.x.com/en/who-we-are/brand-toolkit) · [IBM Plex license](extension/fonts/IBMPlexMono-LICENSE.txt) · [Jacquard 24 license](extension/fonts/Jacquard24-OFL.txt)

## Copy a post image

Open an X post and click the Xoink toolbar icon. Under **Whole post**, click **Save post** for a PNG file in Chrome downloads or **Copy post** for a PNG on the clipboard. You can also paste a public post link into the popup before using these buttons. The image includes the author, text, photos, visible counts, and a quoted post when present. If X has collapsed a long post and its full text is unavailable through the public lookup, open the full post or select **Show more** and export again.

Open **Settings** in the Xoink popup to switch off **Dithered border** or **Xoink watermark** independently for both formats. Both start enabled. Use **PNG dithering** to adjust how far the pixel fade spreads on copied or downloaded PNGs. It starts at 50%. At 0%, PNGs have a clean edge. The border uses the X page’s background color when you export from an open post. The watermark sits beside portrait media when there is room or in the footer for other post layouts.

## Media in the toolbar popup

- **Save MP4** downloads an available MP4 from X. When the player loads a compatible on-demand stream, Xoink can package its video and audio into an MP4 in Chrome.
- **Save GIF** downloads a native GIF when X serves one. For animated GIFs delivered as MP4, it converts the animation locally in a separate tab. Leave that tab open until the download finishes.
- **Downloads** in the footer opens the browser’s download manager, where you can check progress and find saved files.

The extension lists separate attachments in mixed-media posts. **Settings → GIF quality** controls resolution, motion sampling, and the color palette size for GIFs Xoink creates. Whole-post GIFs adapt the palette to each frame and dither colors to smooth gradients. **50%** is the default. At the highest setting, standalone conversions use a longest edge of up to 1080 pixels and sample up to 25 frames per second, subject to source size and clip length. Xoink saves native GIF attachments as supplied. Standalone conversions accept source animations up to 20 seconds and 24 MiB. Use **Save MP4** for the original rendition and larger animations.

Downloads depend on the URLs X makes available. If Xoink can’t find the source from a link or timeline, open the original post and try again. Supported player streams are unencrypted, on-demand HLS with H.264 video and optional AAC audio in fragmented MP4. Live broadcasts and third-party video cards are outside the supported formats.

## Implementation and data handling

| Permission | Purpose |
| --- | --- |
| `activeTab`, `scripting` | Read the post ID, media URLs and player information on the active X tab when the popup opens. |
| `downloads` | Send files to Chrome’s download manager and check when conversions finish. |
| `clipboardWrite` | Write PNG data when you click **Copy Post**. |
| `storage` | Remember the border and watermark switches on this device. |
| X and Twitter pages | Place the Xoink button on visible posts and read the post you select. |
| `cdn.syndication.twimg.com` | Look up a selected public post ID on X’s embed service without credentials. |
| `video.twimg.com` | Fetch X-hosted MP4s or player streams for local export without credentials. |
| `pbs.twimg.com` | Load X-hosted avatars and media previews when building a copied post image. |

Post previews can load from `pbs.twimg.com`. Chrome makes media downloads directly from X’s CDN. Conversion uses Chrome’s decoders and bundled GIF and MP3 encoders. An event-driven service worker renders post images locally. Xoink stores appearance preferences locally. Chrome keeps its normal download history.

Cross-origin requests for lookup and conversion reject redirects. Media URLs are checked against exact HTTPS origins and file paths. The extension uses bounded metadata reads, conversion limits, request timeouts, and a Content Security Policy. Starting a new lookup cancels the previous one. Converters have a **Cancel** button.

MP3 export uses LAME through the unmodified `@breezystack/lamejs` 1.2.7 module in `extension/vendor`. It loads only during MP3 conversion. [LAME project](https://lame.sourceforge.io/) · [Corresponding source](https://github.com/gideonstele/lamejs/tree/1fb0ef5fa177413107e2e107d054a9b994e3f79c) · [Upstream notice](extension/vendor/lamejs-notice.txt) · [LGPL 3.0](extension/vendor/LGPL-3.0.txt) · [GPL 3.0](extension/vendor/GPL-3.0.txt)

Player-stream export uses a bundled subset of Mediabunny 1.66.8 to package video and audio locally without re-encoding. It loads when Xoink uses an HLS source. [Corresponding source](https://registry.npmjs.org/mediabunny/-/mediabunny-1.66.8.tgz) · [MPL 2.0](extension/vendor/mediabunny-MPL-2.0.txt)

## Maintenance

The release includes readable Manifest V3 JavaScript source and tests for parsing, media selection, response limits, and GIF structure. From the extracted package root, run `node --test tests/media.test.mjs` with Node 22 or later. Chrome loads the `extension` directory directly and requires no build step.

Testing in Chrome 158 used fixture posts to check the wordmark placement, the download options, and pasting a copied PNG from text and video posts. The GIF checks covered both native GIF files and MP4-backed animations. Public-link PNG export was also tested through the Chrome toolbar popup.

For managed deployment, distribute a signed release through your organization’s approved Chrome extension channel. This ZIP is an unpacked release for local installation. [Chrome installation guide](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked) · [Chrome Enterprise extension policy](https://support.google.com/chrome/a/answer/9867568)

The public embed lookup uses the same post-ID token convention documented in the open-source react-tweet client. X can change its endpoint or response structure independently of Chrome. [react-tweet implementation](https://github.com/vercel/react-tweet/blob/main/packages/react-tweet/src/api/fetch-tweet.ts)
