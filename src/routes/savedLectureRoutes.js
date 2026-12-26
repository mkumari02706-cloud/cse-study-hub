const express = require('express');
const router = express.Router();
const { getAllSubjects, getSubjectById } = require('../config/subjects');
const savedLectureService = require('../services/savedLectureService');

// GET /saved-lectures - Dedicated Saved Lectures Page
router.get('/', async (req, res) => {
  try {
    const searchQuery = req.query.q || '';
    const selectedSubject = req.query.subject || '';
    const sortOrder = req.query.sort === 'oldest' ? 'oldest' : 'newest';

    const [lectures, stats] = await Promise.all([
      savedLectureService.getLectures({
        search: searchQuery,
        subjectId: selectedSubject,
        sort: sortOrder
      }),
      savedLectureService.getStats()
    ]);

    res.render('pages/saved-lectures', {
      title: 'Saved Lectures - CSE Study Hub',
      subjects: getAllSubjects(),
      lectures,
      stats,
      searchQuery,
      selectedSubject,
      sortOrder,
      activeNav: 'saved-lectures'
    });
  } catch (err) {
    res.status(500).render('pages/error', { title: 'Error', error: err });
  }
});

// GET /saved-lectures/api - JSON List (Search, Filter, Sort)
router.get('/api', async (req, res) => {
  try {
    const search = req.query.q || req.query.search || '';
    const subjectId = req.query.subject || req.query.subjectId || '';
    const sort = req.query.sort === 'oldest' ? 'oldest' : 'newest';

    const lectures = await savedLectureService.getLectures({ search, subjectId, sort });
    res.json({ success: true, count: lectures.length, lectures });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// POST /saved-lectures/api - Create or upsert a saved lecture (deduplicated)
router.post('/api', async (req, res) => {
  try {
    const {
      subjectId,
      unitNumber,
      unitTitle,
      topicTitle,
      title,
      lectureTitle,
      videoUrl,
      videoId,
      transcriptText,
      studyMaterials
    } = req.body;

    if (!subjectId || !(title || lectureTitle || topicTitle)) {
      return res.status(400).json({ success: false, error: 'Subject and lecture title are required.' });
    }

    const result = await savedLectureService.upsertFromAddLecture({
      subjectId,
      unitNumber: parseInt(unitNumber, 10) || 1,
      unitTitle,
      topicTitle: topicTitle || title || lectureTitle,
      lectureTitle: title || lectureTitle || topicTitle,
      videoUrl,
      videoId,
      transcriptText,
      studyMaterials
    });

    res.status(result.isDuplicateUpdated ? 200 : 201).json({
      success: true,
      lecture: result.savedLecture,
      isDuplicateUpdated: result.isDuplicateUpdated
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// GET /saved-lectures/api/:id - Single lecture JSON
router.get('/api/:id', async (req, res) => {
  try {
    const result = await savedLectureService.getLectureById(req.params.id);
    if (!result || !result.lecture) {
      return res.status(404).json({ success: false, error: 'Saved lecture not found.' });
    }
    res.json({ success: true, lecture: result.lecture });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// PUT /saved-lectures/api/:id - Update lecture details
router.put('/api/:id', async (req, res) => {
  try {
    const updated = await savedLectureService.updateLecture(req.params.id, req.body || {});
    res.json({ success: true, lecture: updated });
  } catch (err) {
    const status = err.message.includes('not found') ? 404 : 400;
    res.status(status).json({ success: false, error: err.message });
  }
});

// DELETE /saved-lectures/api/:id - Delete lecture
router.delete('/api/:id', async (req, res) => {
  try {
    const result = await savedLectureService.deleteLecture(req.params.id);
    res.json({ success: true, message: 'Lecture deleted successfully.', result });
  } catch (err) {
    res.status(404).json({ success: false, error: err.message });
  }
});

// POST /saved-lectures/api/:id/delete - Delete fallback endpoint
router.post('/api/:id/delete', async (req, res) => {
  try {
    const result = await savedLectureService.deleteLecture(req.params.id);
    res.json({ success: true, message: 'Lecture deleted successfully.', result });
  } catch (err) {
    res.status(404).json({ success: false, error: err.message });
  }
});

// GET /saved-lectures/:id/export/markdown - Export complete lecture markdown
router.get('/:id/export/markdown', async (req, res) => {
  try {
    const data = await savedLectureService.getLectureById(req.params.id);
    if (!data || !data.lecture) return res.status(404).send('Lecture not found');

    const lec = data.lecture;
    const m = lec.studyMaterials || {};
    const mdContent = `# ${lec.title}

- **Subject**: ${lec.subjectName}
- **Unit**: Unit ${lec.unitNumber}${lec.unitTitle ? ' - ' + lec.unitTitle : ''}
- **Topic**: ${lec.topicTitle || lec.title}
- **Video URL**: ${lec.videoUrl || 'N/A'}
- **Date Added**: ${(lec.createdAt || '').slice(0, 10)}

---

## Transcript

${lec.transcriptText || '*No transcript saved for this lecture.*'}

---

## Hinglish Conceptual Explanation

${m.hinglish || '*N/A*'}

---

## English University Exam Notes

${m.examNotes || '*N/A*'}

---

## Important Exam Questions

${m.importantQuestions || '*N/A*'}

---

## Quick Revision & Key Points

${m.quickRevision || '*N/A*'}

${m.codeExamples ? `---

## Code Examples

${m.codeExamples}
` : ''}
`;

    const filename = `${(lec.title || 'Lecture').replace(/[^a-zA-Z0-9_-]/g, '_')}_Lecture.md`;
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(mdContent);
  } catch (err) {
    res.status(500).send(err.message);
  }
});

// GET /saved-lectures/:id - Open Lecture Detail Page (Overview, Transcript, Study Pack)
router.get('/:id', async (req, res) => {
  try {
    const data = await savedLectureService.getLectureById(req.params.id);
    if (!data || !data.lecture) {
      return res.status(404).render('pages/404', {
        title: 'Lecture Not Found',
        message: 'The requested saved lecture could not be found.'
      });
    }

    const allowedTabs = ['overview', 'transcript', 'study-pack'];
    const requestedTab = allowedTabs.includes(req.query.tab) ? req.query.tab : 'overview';
    const subject = getSubjectById(data.lecture.subjectId);

    res.render('pages/saved-lecture-detail', {
      title: `${data.lecture.title} - Saved Lectures`,
      lecture: data.lecture,
      linkedTranscript: data.linkedTranscript,
      linkedNotes: data.linkedNotes,
      subject,
      subjects: getAllSubjects(),
      activeTab: requestedTab,
      activeNav: 'saved-lectures'
    });
  } catch (err) {
    res.status(500).render('pages/error', { title: 'Error', error: err });
  }
});

module.exports = router;
