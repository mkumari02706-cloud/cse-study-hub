const { createModel } = require('./baseModel');

/**
 * SavedLecture Model
 * Dedicated persistent store for user-saved lectures (separate from temporary transcript cache files).
 * Tracks metadata, YouTube URL, transcript text/availability, generated study pack/availability,
 * and optional links to subject-folder library notes and transcription workspace records.
 */
const SavedLecture = createModel('SavedLecture', 'saved_lectures', {
  title: { type: String, required: true },
  subjectId: { type: String, required: true },
  subjectName: { type: String, default: '' },
  unitNumber: { type: Number, default: 1 },
  unitTitle: { type: String, default: '' },
  topicTitle: { type: String, default: '' },
  videoUrl: { type: String, default: '' },
  videoId: { type: String, default: null },
  transcriptText: { type: String, default: '' },
  hasTranscript: { type: Boolean, default: false },
  studyMaterials: {
    hinglish: String,
    examNotes: String,
    importantQuestions: String,
    quickRevision: String,
    codeExamples: String
  },
  hasStudyPack: { type: Boolean, default: false },
  libraryId: { type: String, default: null },
  transcriptId: { type: String, default: null },
  notesId: { type: String, default: null },
  sourceType: { type: String, default: 'add_lecture' }, // 'add_lecture', 'youtube', 'manual', 'transcription'
  files: { type: Object, default: {} },
  createdAt: { type: String, default: () => new Date().toISOString() },
  updatedAt: { type: String, default: () => new Date().toISOString() }
});

module.exports = SavedLecture;
