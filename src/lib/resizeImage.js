/**
 * Shrinks a photo before it is uploaded (MAIN-177): a phone photo is 3–8 MB, and a part
 * picture needs no more than about 1600 px on its longest side. Re-encoding as JPEG also
 * turns formats Drive's upload function refuses (an iPhone's HEIC, where the browser can
 * read it) into one it accepts.
 *
 * If the browser cannot read the file as an image, the original file is returned and the
 * upload function decides (it accepts JPEG, PNG, GIF and WebP).
 */
export async function resizeImage(file, maxSide = 1600, quality = 0.85) {
    let bitmap
    try {
        bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
    } catch {
        return file
    }
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
    const width = Math.round(bitmap.width * scale)
    const height = Math.round(bitmap.height * scale)

    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height)
    bitmap.close?.()

    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality))
    if (!blob) return file
    return new File([blob], file.name.replace(/\.[^.]*$/, '') + '.jpg', { type: 'image/jpeg' })
}
