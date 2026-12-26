const fs = require('fs');
const { SavedLecture, LectureTranscript, LectureNotes } = require('../models');
const { getSubjectById } = require('../config/subjects');
const fileService = require('./fileService');
const youtubeService = require('./youtubeService');

function normalizeText(value) {
  return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function extractVideoId(url) {
  if (!url) return null;
  if (typeof youtubeService.extractVideoId === 'function') {
    const extracted = youtubeService.extractVideoId(url);
    if (extracted) return extracted;
  }
  const match = String(url).match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/);
  return match ? match[1] : null;
}

function hasGeneratedStudyPack(materials) {
  if (!materials || typeof materials !== 'object') return false;
  return Boolean(
    (materials.hinglish && String(materials.hinglish).trim()) ||
    (materials.examNotes && String(materials.examNotes).trim()) ||
    (materials.importantQuestions && String(materials.importantQuestions).trim()) ||
    (materials.quickRevision && String(materials.quickRevision).trim()) ||
    (materials.codeExamples && String(materials.codeExamples).trim())
  );
}

function normalizeStudyMaterials(materials = {}) {
  const src = materials && typeof materials === 'object' ? materials : {};
  return {
    hinglish: typeof src.hinglish === 'string' ? src.hinglish : '',
    examNotes: typeof src.examNotes === 'string' ? src.examNotes : '',
    importantQuestions: typeof src.importantQuestions === 'string' ? src.importantQuestions : '',
    quickRevision: typeof src.quickRevision === 'string' ? src.quickRevision : '',
    codeExamples: typeof src.codeExamples === 'string' ? src.codeExamples : ''
  };
}

function readTranscriptFromDisk(files) {
  if (!files || !files.transcript || typeof files.transcript !== 'string') return '';
  try {
    if (!fs.existsSync(files.transcript)) return '';
    const raw = fs.readFileSync(files.transcript, 'utf-8');
    const marker = '## Transcript Content';
    const idx = raw.indexOf(marker);
    if (idx !== -1) {
      return raw.slice(idx + marker.length).trim();
    }
    return raw.trim();
  } catch (err) {
    return '';
  }
}

/**
 * Find an existing saved lecture matching the same subject + videoId or normalized title/URL
 * to prevent duplicate lecture records.
 */
async function findDuplicate({ subjectId, videoId, videoUrl, title, topicTitle, excludeId = null }) {
  const all = await SavedLecture.find(subjectId ? { subjectId } : {});
  const normTitle = normalizeText(title || topicTitle);
  const normTopic = normalizeText(topicTitle || title);
  const normUrl = normalizeText(videoUrl);
  const resolvedVideoId = videoId || extractVideoId(videoUrl);

  return all.find(item => {
    if (excludeId && (item.id === excludeId || item._id === excludeId)) return false;

    // 1. Same subject + same YouTube video ID
    if (resolvedVideoId && item.videoId && item.videoId === resolvedVideoId && item.subjectId === subjectId) {
      return true;
    }

    // 2. Same subject + same normalized video URL
    if (normUrl && item.videoUrl && normalizeText(item.videoUrl) === normUrl && item.subjectId === subjectId) {
      return true;
    }

    // 3. Same subject + exact same normalized title (when no conflicting video IDs exist)
    const itemTitle = normalizeText(item.title);
    const itemTopic = normalizeText(item.topicTitle);
    const videoConflict = resolvedVideoId && item.videoId && resolvedVideoId !== item.videoId;
    if (!videoConflict && item.subjectId === subjectId && normTitle) {
      if (itemTitle === normTitle && (!normTopic || itemTopic === normTopic)) {
        return true;
      }
    }

    return false;
  }) || null;
}

/**
 * Sync any existing library.json entries that aren't yet in saved_lectures.json
 * (one-time/lazy backfill so previously saved lectures appear seamlessly without touching cache files).
 */
async function syncLegacyLibraryEntries() {
  const libraryItems = fileService.loadLibraryIndex();
  if (!Array.isArray(libraryItems) || libraryItems.length === 0) return;

  const existing = await SavedLecture.find({});
  const existingLibraryIds = new Set(existing.map(x => x.libraryId).filter(Boolean));

  for (const lib of libraryItems) {
    if (!lib || !lib.id || existingLibraryIds.has(lib.id)) continue;

    const dup = await findDuplicate({
      subjectId: lib.subjectId,
      videoId: lib.videoId,
      videoUrl: lib.videoUrl,
      title: lib.lectureTitle || lib.topicTitle,
      topicTitle: lib.topicTitle
    });
    if (dup) continue;

    const materials = normalizeStudyMaterials(lib.materials);
    const transcriptText = readTranscriptFromDisk(lib.files);
    const resolvedVideoId = lib.videoId || extractVideoId(lib.videoUrl);

    await SavedLecture.create({
      title: lib.lectureTitle || lib.topicTitle || 'Untitled Lecture',
      subjectId: lib.subjectId,
      subjectName: lib.subjectName || (getSubjectById(lib.subjectId)?.name || lib.subjectId),
      unitNumber: parseInt(lib.unitNumber, 10) || 1,
      unitTitle: lib.unitTitle || '',
      topicTitle: lib.topicTitle || lib.lectureTitle || '',
      videoUrl: lib.videoUrl || '',
      videoId: resolvedVideoId,
      transcriptText,
      hasTranscript: Boolean(transcriptText.trim()),
      studyMaterials: materials,
      hasStudyPack: hasGeneratedStudyPack(materials),
      libraryId: lib.id,
      sourceType: resolvedVideoId ? 'youtube' : 'add_lecture',
      files: lib.files || {},
      createdAt: lib.createdAt || new Date().toISOString(),
      updatedAt: lib.updatedAt || lib.createdAt || new Date().toISOString()
    });
  }
}

/**
 * Automatically save or update a lecture added through the Add Lecture page.
 * Avoids duplicate records and preserves subject-wise disk files via fileService.
 */
async function upsertFromAddLecture({
  subjectId,
  unitNumber = 1,
  unitTitle = '',
  topicTitle = '',
  lectureTitle = '',
  videoUrl = '',
  videoId = null,
  transcriptText = '',
  studyMaterials = {}
}) {
  const subject = getSubjectById(subjectId);
  if (!subject) throw new Error(`Subject with ID "${subjectId}" not found.`);

  const cleanTitle = String(lectureTitle || topicTitle || '').trim();
  const cleanTopic = String(topicTitle || lectureTitle || '').trim();
  if (!cleanTitle) throw new Error('Lecture title or topic is required.');

  const cleanUrl = String(videoUrl || '').trim();
  const resolvedVideoId = videoId || extractVideoId(cleanUrl);
  const cleanTranscript = String(transcriptText || '').trim();
  const normalizedMaterials = normalizeStudyMaterials(studyMaterials);
  const parsedUnit = parseInt(unitNumber, 10) || 1;
  const hasPack = hasGeneratedStudyPack(normalizedMaterials);

  const existing = await findDuplicate({
    subjectId: subject.id,
    videoId: resolvedVideoId,
    videoUrl: cleanUrl,
    title: cleanTitle,
    topicTitle: cleanTopic
  });

  if (existing) {
    // Merge new content without wiping previously saved transcript or study pack
    const mergedTranscript = cleanTranscript || existing.transcriptText || '';
    const mergedMaterials = hasPack
      ? {
          hinglish: normalizedMaterials.hinglish || existing.studyMaterials?.hinglish || '',
          examNotes: normalizedMaterials.examNotes || existing.studyMaterials?.examNotes || '',
          importantQuestions: normalizedMaterials.importantQuestions || existing.studyMaterials?.importantQuestions || '',
          quickRevision: normalizedMaterials.quickRevision || existing.studyMaterials?.quickRevision || '',
          codeExamples: normalizedMaterials.codeExamples || existing.studyMaterials?.codeExamples || ''
        }
      : normalizeStudyMaterials(existing.studyMaterials);

    let libraryRecord = null;
    if (existing.libraryId && fileService.getLectureById(existing.libraryId)) {
      libraryRecord = fileService.updateLectureContent(existing.libraryId, mergedMaterials);
      // Also update transcript markdown file on disk if new transcript was provided
      if (cleanTranscript && libraryRecord.files && libraryRecord.files.transcript && fs.existsSync(libraryRecord.files.transcript)) {
        const dateStr = new Date().toISOString().slice(0, 10);
        const transcriptMd = `# Video Transcript: ${cleanTitle}

- **Subject**: ${subject.name}
- **Unit**: Unit ${parsedUnit} - ${unitTitle || existing.unitTitle || ''}
- **Topic**: ${cleanTopic || existing.topicTitle}
- **Video URL**: ${cleanUrl || existing.videoUrl || 'Manual Transcript'}
- **Date Updated**: ${dateStr}

---

## Transcript Content

${mergedTranscript}
`;
        fs.writeFileSync(libraryRecord.files.transcript, transcriptMd, 'utf-8');
      }
    } else {
      libraryRecord = await fileService.saveStudyPack({
        subjectId: subject.id,
        unitNumber: parsedUnit,
        unitTitle: unitTitle || existing.unitTitle || '',
        topicTitle: cleanTopic || existing.topicTitle,
        lectureTitle: cleanTitle,
        videoUrl: cleanUrl || existing.videoUrl || '',
        videoId: resolvedVideoId || existing.videoId || null,
        transcriptText: mergedTranscript,
        studyMaterials: mergedMaterials
      });
    }

    existing.title = cleanTitle;
    existing.subjectId = subject.id;
    existing.subjectName = subject.name;
    existing.unitNumber = parsedUnit;
    existing.unitTitle = unitTitle || existing.unitTitle || '';
    existing.topicTitle = cleanTopic || existing.topicTitle;
    existing.videoUrl = cleanUrl || existing.videoUrl || '';
    existing.videoId = resolvedVideoId || existing.videoId || null;
    existing.transcriptText = mergedTranscript;
    existing.hasTranscript = Boolean(mergedTranscript.trim());
    existing.studyMaterials = mergedMaterials;
    existing.hasStudyPack = hasGeneratedStudyPack(mergedMaterials);
    existing.libraryId = libraryRecord ? libraryRecord.id : existing.libraryId;
    existing.files = (libraryRecord && libraryRecord.files) ? libraryRecord.files : (existing.files || {});
    existing.sourceType = resolvedVideoId ? 'youtube' : (existing.sourceType || 'add_lecture');
    await existing.save();

    return {
      savedLecture: existing,
      libraryLecture: libraryRecord,
      isDuplicateUpdated: true
    };
  }

  // New lecture: save subject-folder files & library record first
  const libraryLecture = await fileService.saveStudyPack({
    subjectId: subject.id,
    unitNumber: parsedUnit,
    unitTitle,
    topicTitle: cleanTopic,
    lectureTitle: cleanTitle,
    videoUrl: cleanUrl,
    videoId: resolvedVideoId,
    transcriptText: cleanTranscript,
    studyMaterials: normalizedMaterials
  });

  const savedLecture = await SavedLecture.create({
    title: cleanTitle,
    subjectId: subject.id,
    subjectName: subject.name,
    unitNumber: parsedUnit,
    unitTitle,
    topicTitle: cleanTopic,
    videoUrl: cleanUrl,
    videoId: resolvedVideoId,
    transcriptText: cleanTranscript,
    hasTranscript: Boolean(cleanTranscript),
    studyMaterials: normalizedMaterials,
    hasStudyPack: hasPack,
    libraryId: libraryLecture.id,
    sourceType: resolvedVideoId ? 'youtube' : 'add_lecture',
    files: libraryLecture.files || {}
  });

  return {
    savedLecture,
    libraryLecture,
    isDuplicateUpdated: false
  };
}

/**
 * Retrieve all saved lectures with search (title/topic/subject), subject filter, and sort (newest/oldest).
 */
async function getLectures({ search = '', subjectId = '', sort = 'newest' } = {}) {
  await syncLegacyLibraryEntries();

  let items = await SavedLecture.find({});

  if (subjectId && subjectId.trim()) {
    items = items.filter(item => item.subjectId === subjectId.trim());
  }

  if (search && search.trim()) {
    const q = search.trim().toLowerCase();
    items = items.filter(item =>
      (item.title && item.title.toLowerCase().includes(q)) ||
      (item.topicTitle && item.topicTitle.toLowerCase().includes(q)) ||
      (item.subjectName && item.subjectName.toLowerCase().includes(q)) ||
      (item.unitTitle && item.unitTitle.toLowerCase().includes(q))
    );
  }

  items.sort((a, b) => {
    const tA = new Date(a.createdAt || 0).getTime();
    const tB = new Date(b.createdAt || 0).getTime();
    return sort === 'oldest' ? tA - tB : tB - tA;
  });

  return items;
}

async function getStats() {
  await syncLegacyLibraryEntries();
  const all = await SavedLecture.find({});
  const uniqueSubjects = new Set(all.map(x => x.subjectId).filter(Boolean));
  return {
    total: all.length,
    withTranscript: all.filter(x => x.hasTranscript || Boolean((x.transcriptText || '').trim())).length,
    withStudyPack: all.filter(x => x.hasStudyPack || hasGeneratedStudyPack(x.studyMaterials)).length,
    subjectCount: uniqueSubjects.size
  };
}

async function getLectureById(id) {
  await syncLegacyLibraryEntries();
  const lecture = await SavedLecture.findById(id);
  if (!lecture) return null;

  // Fallback read transcript from disk file if not stored inline
  if (!lecture.transcriptText && lecture.files && lecture.files.transcript) {
    const diskText = readTranscriptFromDisk(lecture.files);
    if (diskText) {
      lecture.transcriptText = diskText;
      lecture.hasTranscript = true;
    }
  }

  // Fallback read linked transcription workspace record if present
  let linkedTranscript = null;
  let linkedNotes = null;
  if (lecture.transcriptId) {
    linkedTranscript = await LectureTranscript.findById(lecture.transcriptId);
    if (linkedTranscript && !lecture.transcriptText && linkedTranscript.rawText) {
      lecture.transcriptText = linkedTranscript.rawText;
      lecture.hasTranscript = true;
    }
  }
  if (lecture.notesId) {
    linkedNotes = await LectureNotes.findById(lecture.notesId);
  }

  lecture.hasTranscript = Boolean(lecture.hasTranscript || (lecture.transcriptText && lecture.transcriptText.trim()));
  lecture.hasStudyPack = Boolean(lecture.hasStudyPack || hasGeneratedStudyPack(lecture.studyMaterials) || linkedNotes);

  return {
    lecture,
    linkedTranscript,
    linkedNotes
  };
}

async function updateLecture(id, updates = {}) {
  const existing = await SavedLecture.findById(id);
  if (!existing) throw new Error(`Saved lecture with ID "${id}" not found.`);

  const nextSubjectId = updates.subjectId || existing.subjectId;
  const subject = getSubjectById(nextSubjectId);
  if (!subject) throw new Error(`Subject with ID "${nextSubjectId}" not found.`);

  const nextTitle = updates.title !== undefined ? String(updates.title).trim() : existing.title;
  if (!nextTitle) throw new Error('Lecture title cannot be empty.');

  const nextTopic = updates.topicTitle !== undefined ? String(updates.topicTitle).trim() : existing.topicTitle;
  const nextUrl = updates.videoUrl !== undefined ? String(updates.videoUrl).trim() : (existing.videoUrl || '');
  const nextVideoId = updates.videoUrl !== undefined ? extractVideoId(nextUrl) : existing.videoId;
  const nextUnit = updates.unitNumber !== undefined ? (parseInt(updates.unitNumber, 10) || 1) : existing.unitNumber;
  const nextUnitTitle = updates.unitTitle !== undefined ? String(updates.unitTitle).trim() : (existing.unitTitle || '');

  // Guard against creating a duplicate by renaming to an existing lecture
  const dup = await findDuplicate({
    subjectId: subject.id,
    videoId: nextVideoId,
    videoUrl: nextUrl,
    title: nextTitle,
    topicTitle: nextTopic,
    excludeId: existing.id
  });
  if (dup) {
    throw new Error(`A saved lecture "${dup.title}" already exists for ${subject.name}.`);
  }

  existing.title = nextTitle;
  existing.subjectId = subject.id;
  existing.subjectName = subject.name;
  existing.unitNumber = nextUnit;
  existing.unitTitle = nextUnitTitle;
  existing.topicTitle = nextTopic || nextTitle;
  existing.videoUrl = nextUrl;
  existing.videoId = nextVideoId;

  if (updates.transcriptText !== undefined) {
    existing.transcriptText = String(updates.transcriptText || '');
    existing.hasTranscript = Boolean(existing.transcriptText.trim());
  }

  if (updates.studyMaterials && typeof updates.studyMaterials === 'object') {
    const merged = normalizeStudyMaterials({
      ...(existing.studyMaterials || {}),
      ...updates.studyMaterials
    });
    existing.studyMaterials = merged;
    existing.hasStudyPack = hasGeneratedStudyPack(merged);
  }

  await existing.save();

  // Keep linked library.json record metadata/content in sync when present
  if (existing.libraryId) {
    try {
      const libItems = fileService.loadLibraryIndex();
      const idx = libItems.findIndex(item => item.id === existing.libraryId);
      if (idx !== -1) {
        libItems[idx].lectureTitle = existing.title;
        libItems[idx].topicTitle = existing.topicTitle;
        libItems[idx].subjectId = existing.subjectId;
        libItems[idx].subjectName = existing.subjectName;
        libItems[idx].unitNumber = existing.unitNumber;
        libItems[idx].unitTitle = existing.unitTitle;
        libItems[idx].videoUrl = existing.videoUrl;
        libItems[idx].videoId = existing.videoId;
        libItems[idx].updatedAt = existing.updatedAt;
        if (updates.studyMaterials) {
          libItems[idx].materials = existing.studyMaterials;
        }
        const path = require('path');
        const { ROOT_DIR } = require('../config/subjects');
        fs.writeFileSync(path.join(ROOT_DIR, 'data', 'library.json'), JSON.stringify(libItems, null, 2), 'utf-8');
      }
    } catch (syncErr) {
      console.warn('[SavedLectureService] Could not sync library metadata:', syncErr.message);
    }
  }

  return existing;
}

async function deleteLecture(id) {
  const existing = await SavedLecture.findById(id);
  if (!existing) throw new Error(`Saved lecture with ID "${id}" not found.`);

  // Remove linked library record and markdown files safely if still present
  if (existing.libraryId) {
    try {
      fileService.deleteLecture(existing.libraryId);
    } catch (err) {
      // Already removed or absent; continue deleting saved lecture record
    }
  }

  await SavedLecture.deleteOne({ id: existing.id });
  return { success: true, deletedId: existing.id };
}

module.exports = {
  extractVideoId,
  hasGeneratedStudyPack,
  findDuplicate,
  syncLegacyLibraryEntries,
  upsertFromAddLecture,
  getLectures,
  getStats,
  getLectureById,
  updateLecture,
  deleteLecture
};
