module.exports = {

    id:      'fix-feedback',
    chip:    'Feedback to address',
    label:   'Review feedback to address',
    // A review, not agent work. The chip is the first thing read on a card, and `agent` said this
    // was something an agent was doing - when what it is is a human reviewer waiting on you.
    kind:    'review',
    lede:    'comments',
    rules:   ['fix-feedback'],
    summary: '{why}',
    wants:   ['comments', 'stat', 'checks', 'media'],
    // One action for a review's feedback, the same one the rail's feedback stage and My Work offer
    // (2026-11-27, the person: "We should get rid of answer the questions action. We should just have
    // address feedback"): the skill fixes what has merit, answers what does not, and pushes.
    actions: [
      { label: 'Address feedback', verb: 'ask', prompt: 'Use the my-pr-address-feedback skill for {what} in {workspace}: fix what has merit, answer what does not, and push.' },
      { label: 'Open the pull request', verb: 'url' },
      { verb: 'snooze', hours: 8 },
    ],
};
