import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import type { Metadata, Sharp } from 'sharp';
import gifResize from '@gumlet/gif-resize';
import { Animation, ImageType as ImageScriptType } from 'imagescript';
import { IMAGE_TYPES, ImageType } from '../config.js';

// libvips otherwise uses every core; keep image work inside the CDN cgroup with pack 7z.
sharp.concurrency(2);

type RasterOutputExt = '.jpg' | '.png' | '.webp';

/** Normalize upload extension to a supported raster output extension. */
export function normalizeRasterOutputExt(extWithDot: string): RasterOutputExt {
    const ext = extWithDot.toLowerCase();
    if (ext === '.jpg' || ext === '.jpeg') return '.jpg';
    if (ext === '.webp') return '.webp';
    return '.png';
}

/** Prefer the on-disk extension; fall back to Sharp-detected format when missing. */
export function resolveRasterOutputExt(filePath: string, metadata?: Metadata): RasterOutputExt {
    const fromPath = path.extname(filePath);
    if (fromPath) {
        return normalizeRasterOutputExt(fromPath);
    }
    const format = metadata?.format?.toLowerCase();
    if (format === 'jpeg' || format === 'jpg') return '.jpg';
    if (format === 'webp') return '.webp';
    return '.png';
}

/** Apply an explicit encoder so resized output matches the source format (alpha-safe for PNG/WebP). */
export function encodeRasterVariant(pipeline: Sharp, outputExt: RasterOutputExt): Sharp {
    switch (outputExt) {
        case '.jpg':
            return pipeline.flatten({ background: { r: 255, g: 255, b: 255 } }).jpeg({ quality: 88 });
        case '.webp':
            return pipeline.webp({ quality: 88, effort: 4 });
        case '.png':
        default:
            return pipeline.png();
    }
}

async function writeResizedRasterVariant(
    inputPath: string,
    outputPath: string,
    width: number,
    height: number,
    outputExt: RasterOutputExt,
): Promise<void> {
    const pipeline = sharp(inputPath).resize(width, height, {
        fit: 'inside',
        withoutEnlargement: true,
    });
    await encodeRasterVariant(pipeline, outputExt).toFile(outputPath);
}

/** MIME type for Spaces / HTTP from a file extension (with dot). */
export function mimeTypeForImageExtension(extWithDot: string): string {
    const e = extWithDot.toLowerCase();
    if (e === '.jpg' || e === '.jpeg') return 'image/jpeg';
    if (e === '.png' || e === '.apng') return 'image/png';
    if (e === '.webp') return 'image/webp';
    if (e === '.gif') return 'image/gif';
    return 'image/png';
}

function metaForVariant(
    imageConfigName: string,
    fileId: string,
    filePath: string,
    sizeName: string
): { path: string; mimeType: string } {
    const ext = path.extname(filePath).toLowerCase() || '.png';
    return {
        path: `images/${imageConfigName}/${fileId}/${sizeName}${ext}`,
        mimeType: mimeTypeForImageExtension(ext),
    };
}

/** PROFILE GIF: variant keys use `original_animated`, `large_animated`, … and `original_static`, … (no extension in URL segment). */
async function processProfileGifAnimatedAndStatic(
    filePath: string,
    fileId: string,
    outputDirectory: string,
    imageConfig: (typeof IMAGE_TYPES)['PROFILE'],
): Promise<Record<string, { path: string; mimeType: string }>> {
    const processedFiles: Record<string, { path: string; mimeType: string }> = {};
    const gifBuffer = await fs.promises.readFile(filePath);
    const meta = await sharp(filePath).metadata();
    const innerW = meta.width ?? 0;
    const innerH = meta.height ?? 0;
    const gifExt = path.extname(filePath) || '.gif';

    for (const [size, dimensions] of Object.entries(imageConfig.sizes)) {
        const animKey = size === 'original' ? 'original_animated' : `${size}_animated`;
        if (size === 'original') {
            const outputPath = path.join(outputDirectory, `${animKey}${gifExt}`);
            await fs.promises.copyFile(filePath, outputPath);
            processedFiles[animKey] = metaForVariant(imageConfig.name, fileId, filePath, animKey);
            continue;
        }

        const outputPath = path.join(outputDirectory, `${animKey}${gifExt}`);
        const dw = dimensions.width;
        const dh = dimensions.height;

        if (innerW > 0 && innerH > 0 && innerW <= dw && innerH <= dh) {
            await fs.promises.copyFile(filePath, outputPath);
        } else {
            const resized = await gifResize({
                width: dw,
                height: dh,
                stretch: false
            })(gifBuffer);
            await fs.promises.writeFile(outputPath, resized);
        }

        processedFiles[animKey] = metaForVariant(imageConfig.name, fileId, filePath, animKey);
    }

    const staticOutputExt: RasterOutputExt = meta.hasAlpha ? '.png' : '.jpg';

    for (const [size, dimensions] of Object.entries(imageConfig.sizes)) {
        const staticKey = size === 'original' ? 'original_static' : `${size}_static`;
        const outBasename =
            size === 'original'
                ? `original_static${staticOutputExt}`
                : `${size}_static${staticOutputExt}`;
        const outputPath = path.join(outputDirectory, outBasename);
        const dw = dimensions.width;
        const dh = dimensions.height;
        const staticFrame = sharp(filePath, { animated: true, pages: 1 }).resize(dw, dh, {
            fit: 'inside',
            withoutEnlargement: true,
        });
        await encodeRasterVariant(staticFrame, staticOutputExt).toFile(outputPath);
        processedFiles[staticKey] = {
            path: `images/${imageConfig.name}/${fileId}/${outBasename}`,
            mimeType: mimeTypeForImageExtension(staticOutputExt),
        };
    }

    return processedFiles;
}

/** PNG files with an acTL chunk (APNG), including those stored with a `.png` extension. */
function isAnimatedPng(buffer: Buffer): boolean {
    try {
        const info = ImageScriptType.info(buffer);
        return info?.format === 'png' && info.frameCount > 1;
    } catch {
        return false;
    }
}

/**
 * Resize APNG variants with ImageScript so every frame is kept.
 * Sharp's default PNG pipeline writes only the first frame.
 */
async function processAnimatedPng(
    filePath: string,
    pngBuffer: Buffer,
    fileId: string,
    outputDirectory: string,
    imageConfig: (typeof IMAGE_TYPES)[ImageType],
): Promise<Record<string, { path: string; mimeType: string }>> {
    const processedFiles: Record<string, { path: string; mimeType: string }> = {};
    const info = ImageScriptType.info(pngBuffer);
    const innerW = info?.width ?? 0;
    const innerH = info?.height ?? 0;
    const pngExt = path.extname(filePath) || '.png';
    let source: Animation | null = null;

    for (const [size, dimensions] of Object.entries(imageConfig.sizes)) {
        if (size === 'original') {
            processedFiles[size] = metaForVariant(imageConfig.name, fileId, filePath, size);
            continue;
        }

        const outputPath = path.join(outputDirectory, `${size}${pngExt}`);
        const dw = dimensions.width;
        const dh = dimensions.height;

        if (innerW > 0 && innerH > 0 && innerW <= dw && innerH <= dh) {
            await fs.promises.copyFile(filePath, outputPath);
        } else {
            source ??= await Animation.decode(pngBuffer);
            const resized = source.clone();
            resized.resize({ width: dw, height: dh, fit: 'inside' });
            const encoded = await resized.encodeAPNG();
            await fs.promises.writeFile(outputPath, encoded);
        }

        processedFiles[size] = metaForVariant(imageConfig.name, fileId, outputPath, size);
    }

    return processedFiles;
}

export async function processImage(
    filePath: string,
    imageType: ImageType,
    fileId: string,
    outputDirectory: string
) {
    const imageConfig = IMAGE_TYPES[imageType];
    const processedFiles: Record<string, { path: string; mimeType: string }> = {};
    const ext = path.extname(filePath).toLowerCase();
    const isGif = ext === '.gif';

    if (ext === '.svg') {
        throw new Error('SVG uploads are not supported');
    }

    // Create directory for this image's versions
    if (!fs.existsSync(outputDirectory)) {
        throw new Error('Output directory does not exist');
    }

    if (isGif && imageType === 'PROFILE') {
        const profileGif = await processProfileGifAnimatedAndStatic(
            filePath,
            fileId,
            outputDirectory,
            imageConfig as (typeof IMAGE_TYPES)['PROFILE'],
        );
        Object.assign(processedFiles, profileGif);
        return processedFiles;
    }

    if (isGif) {
        const gifBuffer = await fs.promises.readFile(filePath);
        const meta = await sharp(filePath).metadata();
        const innerW = meta.width ?? 0;
        const innerH = meta.height ?? 0;

        for (const [size, dimensions] of Object.entries(imageConfig.sizes)) {
            if (size === 'original') {
                processedFiles[size] = metaForVariant(imageConfig.name, fileId, filePath, size);
                continue;
            }

            const outputPath = path.join(outputDirectory, `${size}${path.extname(filePath)}`);
            const dw = dimensions.width;
            const dh = dimensions.height;

            if (innerW > 0 && innerH > 0 && innerW <= dw && innerH <= dh) {
                await fs.promises.copyFile(filePath, outputPath);
            } else {
                const resized = await gifResize({
                    width: dw,
                    height: dh,
                    stretch: false
                })(gifBuffer);
                await fs.promises.writeFile(outputPath, resized);
            }

            processedFiles[size] = metaForVariant(imageConfig.name, fileId, filePath, size);
        }

        return processedFiles;
    }

    if (ext === '.png' || ext === '.apng') {
        const pngBuffer = await fs.promises.readFile(filePath);
        if (isAnimatedPng(pngBuffer)) {
            const animatedPng = await processAnimatedPng(
                filePath,
                pngBuffer,
                fileId,
                outputDirectory,
                imageConfig,
            );
            Object.assign(processedFiles, animatedPng);
            return processedFiles;
        }
    }

    const metadata = await sharp(filePath).metadata();
    const outputExt = resolveRasterOutputExt(filePath, metadata);

    for (const [size, dimensions] of Object.entries(imageConfig.sizes)) {
        if (size === 'original') {
            processedFiles[size] = metaForVariant(imageConfig.name, fileId, filePath, size);
            continue;
        }

        const outputPath = path.join(outputDirectory, `${size}${outputExt}`);

        await writeResizedRasterVariant(
            filePath,
            outputPath,
            dimensions.width,
            dimensions.height,
            outputExt,
        );

        processedFiles[size] = metaForVariant(imageConfig.name, fileId, outputPath, size);
    }

    return processedFiles;
}
