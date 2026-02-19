import React, { useState, useEffect } from 'react';
import { 
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine, ResponsiveContainer, Legend 
} from 'recharts';
import { 
  ClipboardList, Plus, Save, FileSpreadsheet, CheckCircle, 
  AlertTriangle, Activity, ArrowLeft, TrendingUp, Calendar, Sparkles, FileText, Loader2, X, Users, Trash2 
} from 'lucide-react';

// --- Firebase Imports ---
import { initializeApp } from "firebase/app";
import { getAuth, signInWithCustomToken, signInAnonymously, onAuthStateChanged } from "firebase/auth";
import { getFirestore, collection, doc, addDoc, updateDoc, deleteDoc, onSnapshot, query } from "firebase/firestore";

// --- Gemini API 설정 ---
const GEMINI_API_KEY = ""; // 런타임 환경에서 주입됨
const GEMINI_MODEL = "gemini-2.5-flash-preview-09-2025";

async function callGeminiAPI(prompt) {
  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${GEMINI_API_KEY}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }]
        })
      }
    );

    if (!response.ok) throw new Error('API 호출 실패');
    
    const data = await response.json();
    return data.candidates?.[0]?.content?.parts?.[0]?.text || "분석 결과를 가져올 수 없습니다.";
  } catch (error) {
    console.error("Gemini API Error:", error);
    return "AI 분석 중 오류가 발생했습니다. 잠시 후 다시 시도해주세요.";
  }
}

// --- 유틸리티 및 목업 데이터 ---

const downloadCSV = (data) => {
  const headers = ['ID', '수지명', '유형', '상태', '원인', '관리포인트', '시작일', '종료일', '규격상한', '규격하한', '목표값'];
  const rows = data.map(item => [
    item.id,
    item.resinName,
    item.type,
    item.status,
    item.cause,
    item.point,
    item.startDate,
    item.endDate,
    item.specs.usl,
    item.specs.lsl,
    item.specs.target
  ]);

  let csvContent = "data:text/csv;charset=utf-8,\uFEFF" 
    + headers.join(",") + "\n" 
    + rows.map(e => e.join(",")).join("\n");

  const encodedUri = encodeURI(csvContent);
  const link = document.createElement("a");
  link.setAttribute("href", encodedUri);
  link.setAttribute("download", "품질이력관리_데이터.csv");
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
};

const calculateCpk = (logs, usl, lsl) => {
  if (!logs || logs.length < 2) return 0;
  const values = logs.map(l => parseFloat(l.value)).filter(v => !isNaN(v));
  if (values.length === 0) return 0;

  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const stdDev = Math.sqrt(values.map(x => Math.pow(x - mean, 2)).reduce((a, b) => a + b) / (values.length - 1));
  
  if (stdDev === 0) return 9.99;

  const cpu = (usl - mean) / (3 * stdDev);
  const cpl = (mean - lsl) / (3 * stdDev);
  
  return Math.min(cpu, cpl).toFixed(2);
};

// --- 컴포넌트 시작 ---

export default function QualityHistoryApp() {
  const [view, setView] = useState('dashboard');
  const [selectedId, setSelectedId] = useState(null);
  
  // UI 상태 (모달, 에러메시지)
  // modalConfig: { type: 'close' | 'delete', targetId: string | null }
  const [modalConfig, setModalConfig] = useState({ type: null, targetId: null });
  const [errorMessage, setErrorMessage] = useState('');
  
  // AI 관련 상태
  const [aiAnalysis, setAiAnalysis] = useState(null);
  const [isAiLoading, setIsAiLoading] = useState(false);
  const [aiAnalysisType, setAiAnalysisType] = useState(null);

  // Firebase State
  const [user, setUser] = useState(null);
  const [entries, setEntries] = useState([]);
  const [isFirebaseReady, setIsFirebaseReady] = useState(false);

  // --- Firebase Initialization ---
  const firebaseConfig = JSON.parse(__firebase_config);
  const app = initializeApp(firebaseConfig);
  const auth = getAuth(app);
  const db = getFirestore(app);
  const appId = typeof __app_id !== 'undefined' ? __app_id : 'default-app-id';

  // 1. Auth Init
  useEffect(() => {
    const initAuth = async () => {
      if (typeof __initial_auth_token !== 'undefined' && __initial_auth_token) {
        await signInWithCustomToken(auth, __initial_auth_token);
      } else {
        await signInAnonymously(auth);
      }
    };
    initAuth();
    const unsubscribe = onAuthStateChanged(auth, (u) => {
      setUser(u);
      setIsFirebaseReady(!!u);
    });
    return () => unsubscribe();
  }, []);

  // 2. Data Fetching (Firestore)
  useEffect(() => {
    if (!user) return;

    // RULE 1 & 2: Use simple query on the public collection
    const q = query(collection(db, 'artifacts', appId, 'public', 'data', 'quality_entries'));
    
    const unsubscribe = onSnapshot(q, (snapshot) => {
      const loadedEntries = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data()
      }));
      // In-memory sort by creation time (descending)
      loadedEntries.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      setEntries(loadedEntries);
    }, (error) => {
      console.error("Firestore Error:", error);
      setErrorMessage("데이터를 불러오는 중 오류가 발생했습니다.");
    });

    return () => unsubscribe();
  }, [user]);


  const [newEntry, setNewEntry] = useState({
    resinName: '',
    type: '부적합 대책',
    cause: '',
    point: '',
    startDate: new Date().toISOString().split('T')[0],
    endDate: '',
    specs: { usl: '', lsl: '', target: '' }
  });

  const [newLog, setNewLog] = useState({ date: new Date().toISOString().split('T')[0], value: '', content: '' });

  // 에러 메시지 자동 삭제
  useEffect(() => {
    if (errorMessage) {
      const timer = setTimeout(() => setErrorMessage(''), 3000);
      return () => clearTimeout(timer);
    }
  }, [errorMessage]);

  // --- 핸들러 ---

  const showError = (msg) => setErrorMessage(msg);

  const handleCreate = async () => {
    if (!newEntry.resinName || !newEntry.cause) return showError('필수 정보를 모두 입력해주세요.');
    if (!user) return showError("로그인이 필요합니다.");

    try {
      const entry = {
        ...newEntry,
        status: '진행중',
        logs: [],
        createdAt: Date.now(),
        specs: {
          usl: parseFloat(newEntry.specs.usl) || 0,
          lsl: parseFloat(newEntry.specs.lsl) || 0,
          target: parseFloat(newEntry.specs.target) || 0
        }
      };
      
      await addDoc(collection(db, 'artifacts', appId, 'public', 'data', 'quality_entries'), entry);
      
      setView('dashboard');
      setNewEntry({
        resinName: '', type: '부적합 대책', cause: '', point: '',
        startDate: new Date().toISOString().split('T')[0], endDate: '',
        specs: { usl: '', lsl: '', target: '' }
      });
    } catch (error) {
      console.error("Add Error:", error);
      showError("저장에 실패했습니다.");
    }
  };

  const handleAddLog = async () => {
    if (!newLog.value || !newLog.content) return showError('측정값과 내용을 모두 입력해주세요.');
    if (!user) return showError("로그인이 필요합니다.");

    const entry = entries.find(e => e.id === selectedId);
    if (!entry) return;

    const updatedLogs = [...entry.logs, { ...newLog, id: Date.now(), value: parseFloat(newLog.value) }];
    
    try {
      const entryRef = doc(db, 'artifacts', appId, 'public', 'data', 'quality_entries', selectedId);
      await updateDoc(entryRef, { logs: updatedLogs });
      setNewLog({ ...newLog, value: '', content: '' });
    } catch (error) {
      console.error("Update Error:", error);
      showError("로그 추가에 실패했습니다.");
    }
  };

  // 모달 오픈 핸들러
  const handleRequestCloseCase = (id) => {
    setModalConfig({ type: 'close', targetId: id });
  };

  const handleRequestDelete = (id, e) => {
    if(e) e.stopPropagation();
    setModalConfig({ type: 'delete', targetId: id });
  };

  // 모달 확인 버튼 동작
  const confirmAction = async () => {
    if (!user || !modalConfig.targetId) return;
    
    try {
      const entryRef = doc(db, 'artifacts', appId, 'public', 'data', 'quality_entries', modalConfig.targetId);
      
      if (modalConfig.type === 'close') {
        await updateDoc(entryRef, { status: '종료' });
      } else if (modalConfig.type === 'delete') {
        await deleteDoc(entryRef);
        if (selectedId === modalConfig.targetId) setView('dashboard'); // 상세 화면에서 삭제 시 목록으로 이동
      }
      
      setModalConfig({ type: null, targetId: null });
    } catch (error) {
       console.error("Action Error:", error);
       showError("요청 처리 중 오류가 발생했습니다.");
    }
  };

  // --- AI 기능 핸들러 ---

  const handleAnalyzeData = async (entry) => {
    setIsAiLoading(true);
    setAiAnalysisType('analysis');
    setAiAnalysis(null);

    const logsText = entry.logs.map(l => `[${l.date}] 값: ${l.value}, 내용: ${l.content}`).join('\n');
    const prompt = `
      당신은 합성수지 품질 관리 전문가입니다. 다음 데이터를 분석하여 한국어로 답변해주세요.
      
      제품명: ${entry.resinName}
      관리 원인: ${entry.cause}
      규격(Spec): USL ${entry.specs.usl}, LSL ${entry.specs.lsl}, Target ${entry.specs.target}
      측정 데이터 및 조치 이력:
      ${logsText}

      요청사항:
      1. 현재까지의 데이터 트렌드 분석 (상승/하락/안정 등)
      2. 현재 취해진 조치들의 효과성 평가
      3. 향후 추천되는 기술적 조치 사항 3가지 (구체적으로)
    `;

    const result = await callGeminiAPI(prompt);
    setAiAnalysis(result);
    setIsAiLoading(false);
  };

  const handleGenerateReport = async (entry) => {
    setIsAiLoading(true);
    setAiAnalysisType('report');
    setAiAnalysis(null);

    const logsText = entry.logs.map(l => `[${l.date}] 값: ${l.value}, 내용: ${l.content}`).join('\n');
    const cpk = calculateCpk(entry.logs, entry.specs.usl, entry.specs.lsl);
    const prompt = `
      당신은 품질 관리 엔지니어입니다. 다음 이력 데이터를 바탕으로 "품질 개선 완료 보고서" 초안을 작성해주세요.
      
      제품명: ${entry.resinName}
      유형: ${entry.type}
      초기 문제점: ${entry.cause}
      최종 Cpk: ${cpk}
      상세 이력:
      ${logsText}

      보고서 형식:
      1. 개요 (배경 및 목적)
      2. 주요 조치 경과 (시간순 요약)
      3. 결과 및 성과 (Cpk 및 데이터 기반)
      4. 향후 관리 계획
      
      말투는 정중한 보고서체로 작성해주세요.
    `;

    const result = await callGeminiAPI(prompt);
    setAiAnalysis(result);
    setIsAiLoading(false);
  };

  // --- 뷰 컴포넌트 ---

  const renderDashboard = () => (
    <div className="space-y-6">
      <div className="flex justify-between items-center">
        <h2 className="text-2xl font-bold text-gray-800 flex items-center gap-2">
          품질 이력 현황판
          {isFirebaseReady && <span className="text-xs bg-green-100 text-green-700 px-2 py-1 rounded-full font-normal flex items-center gap-1"><Users size={12}/> 공유 됨</span>}
        </h2>
        <div className="space-x-2">
          <button 
            onClick={() => downloadCSV(entries)}
            className="px-4 py-2 bg-green-600 text-white rounded-md hover:bg-green-700 flex items-center gap-2"
          >
            <FileSpreadsheet size={18} /> 엑셀 다운로드
          </button>
          <button 
            onClick={() => setView('form')}
            className="px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 flex items-center gap-2"
          >
            <Plus size={18} /> 신규 등록
          </button>
        </div>
      </div>

      <div className="grid gap-4 grid-cols-1 md:grid-cols-2 lg:grid-cols-3">
        {entries.length === 0 ? (
           <div className="col-span-full py-12 text-center bg-white rounded-xl border border-dashed border-gray-300">
             <div className="text-gray-400 mb-2">등록된 이력 카드가 없습니다.</div>
             <p className="text-sm text-gray-400">우측 상단의 '신규 등록' 버튼을 눌러 시작하세요.</p>
           </div>
        ) : (
          entries.map(entry => (
            <div 
              key={entry.id} 
              onClick={() => { setSelectedId(entry.id); setView('details'); setAiAnalysis(null); }}
              className={`relative group p-5 rounded-xl border cursor-pointer transition-all hover:shadow-lg bg-white
                ${entry.status === '종료' ? 'border-gray-200 opacity-80' : 'border-blue-200 ring-1 ring-blue-50'}
              `}
            >
              <div className="flex justify-between items-start mb-2">
                <span className={`px-2 py-1 rounded-full text-xs font-bold ${
                  entry.type === '부적합 대책' ? 'bg-red-100 text-red-600' : 'bg-orange-100 text-orange-600'
                }`}>
                  {entry.type}
                </span>
                <span className={`flex items-center gap-1 text-sm font-semibold ${
                  entry.status === '종료' ? 'text-gray-500' : 'text-green-600'
                }`}>
                  {entry.status === '종료' ? <CheckCircle size={14}/> : <Activity size={14}/>}
                  {entry.status}
                </span>
              </div>
              <h3 className="text-lg font-bold text-gray-900 mb-1 pr-6">{entry.resinName}</h3>
              <p className="text-sm text-gray-500 mb-4 truncate">{entry.cause}</p>
              
              <div className="flex justify-between text-xs text-gray-400 border-t pt-3">
                <span>관리포인트: {entry.point}</span>
                <span>데이터: {entry.logs ? entry.logs.length : 0}건</span>
              </div>

              {/* 종료된 항목 삭제 버튼 (우측 상단) */}
              {entry.status === '종료' && (
                <button
                  onClick={(e) => handleRequestDelete(entry.id, e)}
                  className="absolute top-4 right-4 p-2 text-gray-400 hover:text-red-500 hover:bg-red-50 rounded-full transition-colors opacity-0 group-hover:opacity-100"
                  title="이력 삭제"
                >
                  <Trash2 size={16} />
                </button>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );

  const renderForm = () => (
    <div className="max-w-2xl mx-auto bg-white p-8 rounded-xl shadow-sm border border-gray-200">
      <div className="flex items-center gap-4 mb-6">
        <button onClick={() => setView('dashboard')} className="text-gray-500 hover:text-gray-800">
          <ArrowLeft />
        </button>
        <h2 className="text-2xl font-bold text-gray-800">신규 이력 등록</h2>
      </div>

      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">수지명 (Grade)</label>
            <input 
              type="text" 
              className="w-full border rounded-md p-2 focus:ring-2 focus:ring-blue-500 outline-none"
              placeholder="예: ABS-HF380"
              value={newEntry.resinName}
              onChange={e => setNewEntry({...newEntry, resinName: e.target.value})}
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">관리 유형</label>
            <select 
              className="w-full border rounded-md p-2"
              value={newEntry.type}
              onChange={e => setNewEntry({...newEntry, type: e.target.value})}
            >
              <option>부적합 대책</option>
              <option>규격 관리(Spec Out 예방)</option>
              <option>공정 개선</option>
            </select>
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">이력 관리 원인</label>
          <textarea 
            className="w-full border rounded-md p-2 h-24 resize-none focus:ring-2 focus:ring-blue-500 outline-none"
            placeholder="예: 최근 유동성 상한치 지속 발생으로 인한 사출 불량 우려"
            value={newEntry.cause}
            onChange={e => setNewEntry({...newEntry, cause: e.target.value})}
          />
        </div>

        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">관리 포인트 (물성 항목)</label>
          <input 
            type="text" 
            className="w-full border rounded-md p-2"
            placeholder="예: MI, Izod Impact, Tensile Strength"
            value={newEntry.point}
            onChange={e => setNewEntry({...newEntry, point: e.target.value})}
          />
        </div>

        <div className="grid grid-cols-3 gap-4 bg-gray-50 p-4 rounded-lg">
          <div>
            <label className="block text-xs font-bold text-gray-500 mb-1">규격 하한 (LSL)</label>
            <input type="number" className="w-full border p-1" value={newEntry.specs.lsl} onChange={e => setNewEntry({...newEntry, specs: {...newEntry.specs, lsl: e.target.value}})} />
          </div>
          <div>
            <label className="block text-xs font-bold text-gray-500 mb-1">목표값 (Target)</label>
            <input type="number" className="w-full border p-1" value={newEntry.specs.target} onChange={e => setNewEntry({...newEntry, specs: {...newEntry.specs, target: e.target.value}})} />
          </div>
          <div>
            <label className="block text-xs font-bold text-gray-500 mb-1">규격 상한 (USL)</label>
            <input type="number" className="w-full border p-1" value={newEntry.specs.usl} onChange={e => setNewEntry({...newEntry, specs: {...newEntry.specs, usl: e.target.value}})} />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">시작일</label>
            <input type="date" className="w-full border rounded-md p-2" value={newEntry.startDate} onChange={e => setNewEntry({...newEntry, startDate: e.target.value})} />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">목표 종료일</label>
            <input type="date" className="w-full border rounded-md p-2" value={newEntry.endDate} onChange={e => setNewEntry({...newEntry, endDate: e.target.value})} />
          </div>
        </div>

        <button 
          onClick={handleCreate}
          className="w-full py-3 bg-blue-600 text-white font-bold rounded-lg hover:bg-blue-700 mt-4 transition-colors"
        >
          이력 카드 생성 시작
        </button>
      </div>
    </div>
  );

  const renderDetails = () => {
    const entry = entries.find(e => e.id === selectedId);
    if (!entry) return null;

    const cpk = calculateCpk(entry.logs, entry.specs.usl, entry.specs.lsl);
    const lastValue = (entry.logs && entry.logs.length > 0) ? entry.logs[entry.logs.length - 1].value : 0;
    const isOutSpec = lastValue > entry.specs.usl || lastValue < entry.specs.lsl;

    return (
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 h-full">
        {/* 왼쪽: 기본 정보 및 로깅 */}
        <div className="lg:col-span-1 space-y-6">
          <div className="bg-white p-6 rounded-xl shadow-sm border border-gray-200">
            <button onClick={() => setView('dashboard')} className="flex items-center text-gray-500 hover:text-black mb-4 text-sm">
              <ArrowLeft size={16} className="mr-1"/> 목록으로
            </button>
            
            <div className="flex justify-between items-start mb-4">
              <div>
                <h1 className="text-2xl font-bold text-gray-900">{entry.resinName}</h1>
                <p className="text-sm text-gray-500">{entry.type}</p>
              </div>
              <div className={`px-3 py-1 rounded-full text-xs font-bold ${entry.status === '종료' ? 'bg-gray-100 text-gray-600' : 'bg-green-100 text-green-600'}`}>
                {entry.status}
              </div>
            </div>

            <div className="space-y-3 text-sm">
              <div>
                <span className="font-bold block text-gray-700">관리 원인</span>
                <p className="text-gray-600 bg-gray-50 p-2 rounded">{entry.cause}</p>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div><span className="font-bold text-gray-700">관리 포인트</span><p>{entry.point}</p></div>
                <div><span className="font-bold text-gray-700">목표 종료</span><p>{entry.endDate || '-'}</p></div>
              </div>
              <div className="border-t pt-2 mt-2">
                 <span className="font-bold text-gray-700">관리 규격 (Spec)</span>
                 <div className="flex justify-between text-gray-600 mt-1">
                   <span>LSL: {entry.specs.lsl}</span>
                   <span>Target: {entry.specs.target}</span>
                   <span>USL: {entry.specs.usl}</span>
                 </div>
              </div>
            </div>

            <div className="mt-6 pt-6 border-t border-gray-100 space-y-2">
              {entry.status !== '종료' ? (
                <button 
                  onClick={() => handleRequestCloseCase(entry.id)}
                  className="w-full py-2 border-2 border-gray-300 text-gray-600 font-bold rounded-lg hover:bg-gray-50 hover:text-red-600 transition-colors"
                >
                  이력 관리 종료 (KPI 도출)
                </button>
              ) : (
                <div className="space-y-2">
                  <div className="text-center py-2 bg-gray-100 rounded text-gray-500 text-sm font-bold">
                    종료된 관리 이력입니다.
                  </div>
                  <button 
                    onClick={() => handleRequestDelete(entry.id)}
                    className="w-full py-2 bg-red-50 text-red-600 border border-red-100 font-bold rounded-lg hover:bg-red-100 transition-colors flex items-center justify-center gap-2"
                  >
                    <Trash2 size={16}/> 이력 데이터 삭제
                  </button>
                </div>
              )}
              
              {/* AI 보고서 생성 버튼 */}
              <button 
                onClick={() => handleGenerateReport(entry)}
                className="w-full py-2 bg-purple-50 text-purple-700 border border-purple-200 font-bold rounded-lg hover:bg-purple-100 transition-colors flex items-center justify-center gap-2"
              >
                {isAiLoading && aiAnalysisType === 'report' ? <Loader2 className="animate-spin" size={16}/> : <FileText size={16}/>}
                ✨ AI 보고서 초안 작성
              </button>
            </div>
          </div>

          {/* 입력 폼 */}
          {entry.status === '진행중' && (
            <div className="bg-white p-6 rounded-xl shadow-sm border border-blue-100 ring-4 ring-blue-50/50">
              <h3 className="font-bold text-lg mb-4 flex items-center gap-2">
                <ClipboardList size={20} className="text-blue-600"/> 
                중간 조치 및 데이터 입력
              </h3>
              <div className="space-y-3">
                <div className="flex gap-2">
                  <div className="w-1/3">
                    <label className="text-xs text-gray-500">측정일</label>
                    <input 
                      type="date" 
                      className="w-full border rounded p-2 text-sm"
                      value={newLog.date}
                      onChange={e => setNewLog({...newLog, date: e.target.value})}
                    />
                  </div>
                  <div className="w-2/3">
                    <label className="text-xs text-gray-500">측정값 ({entry.point})</label>
                    <input 
                      type="number" 
                      step="0.1"
                      className="w-full border rounded p-2 text-sm"
                      placeholder="수치 입력"
                      value={newLog.value}
                      onChange={e => setNewLog({...newLog, value: e.target.value})}
                    />
                  </div>
                </div>
                <div>
                  <label className="text-xs text-gray-500">조치 및 특이사항</label>
                  <textarea 
                    className="w-full border rounded p-2 text-sm resize-none h-20"
                    placeholder="공정 변경 사항이나 특이점 기록"
                    value={newLog.content}
                    onChange={e => setNewLog({...newLog, content: e.target.value})}
                  />
                </div>
                <button 
                  onClick={handleAddLog}
                  className="w-full bg-blue-600 text-white py-2 rounded font-bold hover:bg-blue-700"
                >
                  기록 추가
                </button>
              </div>
            </div>
          )}
        </div>

        {/* 오른쪽: 차트 및 히스토리 */}
        <div className="lg:col-span-2 space-y-6">
          
          {/* KPI 카드 */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className={`p-4 rounded-xl border ${isOutSpec ? 'bg-red-50 border-red-200' : 'bg-white border-gray-200'}`}>
              <div className="text-xs text-gray-500 mb-1">현재 상태 (Latest)</div>
              <div className={`text-2xl font-bold ${isOutSpec ? 'text-red-600' : 'text-green-600'}`}>
                {lastValue || '-'}
                {isOutSpec && <AlertTriangle className="inline ml-2" size={20}/>}
              </div>
            </div>
            <div className="bg-white p-4 rounded-xl border border-gray-200">
              <div className="text-xs text-gray-500 mb-1">공정 능력 지수 (Cpk)</div>
              <div className="text-2xl font-bold text-blue-600">{cpk}</div>
              <div className="text-xs text-gray-400">Target: &gt; 1.33</div>
            </div>
            <div className="bg-white p-4 rounded-xl border border-gray-200">
               <div className="text-xs text-gray-500 mb-1">데이터 수</div>
               <div className="text-2xl font-bold text-gray-700">{entry.logs ? entry.logs.length : 0} <span className="text-sm font-normal">points</span></div>
            </div>
          </div>

          {/* AI 분석 결과 섹션 (조건부 렌더링) */}
          {(aiAnalysis || isAiLoading) && (
            <div className="bg-gradient-to-r from-purple-50 to-white p-6 rounded-xl border border-purple-100 shadow-sm relative overflow-hidden">
              <div className="absolute top-0 right-0 p-4 opacity-10">
                <Sparkles size={100} className="text-purple-500"/>
              </div>
              <h3 className="font-bold text-purple-800 flex items-center gap-2 mb-3">
                <Sparkles size={20}/> 
                {aiAnalysisType === 'report' ? 'AI 품질 보고서 초안' : 'AI 데이터 심층 분석 결과'}
              </h3>
              {isAiLoading ? (
                <div className="flex items-center gap-2 text-purple-600 py-4">
                  <Loader2 className="animate-spin" />
                  <span>Gemini AI가 데이터를 분석하고 있습니다...</span>
                </div>
              ) : (
                <div className="prose prose-sm max-w-none text-gray-700 whitespace-pre-line bg-white/50 p-4 rounded-lg border border-purple-50">
                  {aiAnalysis}
                </div>
              )}
            </div>
          )}

          {/* 관리도 (Control Chart) */}
          <div className="bg-white p-6 rounded-xl shadow-sm border border-gray-200 h-96 relative">
            <div className="flex justify-between items-center mb-4">
              <h3 className="font-bold text-lg flex items-center gap-2">
                <TrendingUp size={20} className="text-gray-700"/>
                관리도 (X-Bar Chart)
              </h3>
              <button 
                onClick={() => handleAnalyzeData(entry)}
                className="text-xs bg-indigo-600 text-white px-3 py-1.5 rounded-full hover:bg-indigo-700 flex items-center gap-1 transition-all"
              >
                <Sparkles size={12}/> ✨ AI 트렌드 분석
              </button>
            </div>
            <ResponsiveContainer width="100%" height="85%">
              <LineChart data={entry.logs}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="date" tick={{fontSize: 12}} />
                <YAxis domain={['auto', 'auto']} />
                <Tooltip />
                <Legend />
                <ReferenceLine y={entry.specs.usl} label="USL" stroke="red" strokeDasharray="3 3" />
                <ReferenceLine y={entry.specs.lsl} label="LSL" stroke="red" strokeDasharray="3 3" />
                <ReferenceLine y={entry.specs.target} label="Target" stroke="green" strokeDasharray="5 5" />
                <Line 
                  type="monotone" 
                  dataKey="value" 
                  stroke="#2563eb" 
                  strokeWidth={2} 
                  activeDot={{ r: 8 }} 
                  name="측정값"
                />
              </LineChart>
            </ResponsiveContainer>
          </div>

          {/* 히스토리 리스트 */}
          <div className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden">
            <div className="p-4 bg-gray-50 border-b border-gray-200 font-bold text-gray-700">
              상세 이력 (History Log)
            </div>
            <div className="divide-y divide-gray-100">
              {(!entry.logs || entry.logs.length === 0) ? (
                <div className="p-8 text-center text-gray-400">데이터가 없습니다.</div>
              ) : (
                [...entry.logs].reverse().map(log => (
                  <div key={log.id} className="p-4 hover:bg-gray-50 transition-colors">
                    <div className="flex justify-between mb-1">
                      <span className="text-sm font-bold text-gray-800 flex items-center gap-2">
                        <Calendar size={14} className="text-gray-400"/> {log.date}
                      </span>
                      <span className={`text-sm font-mono font-bold ${
                        (log.value > entry.specs.usl || log.value < entry.specs.lsl) ? 'text-red-500' : 'text-blue-600'
                      }`}>
                        {log.value}
                      </span>
                    </div>
                    <p className="text-sm text-gray-600">{log.content}</p>
                  </div>
                ))
              )}
            </div>
          </div>

        </div>
      </div>
    );
  };

  return (
    <div className="min-h-screen bg-gray-100 p-4 md:p-8 font-sans relative">
      
      {/* 글로벌 에러/알림 메시지 */}
      {errorMessage && (
        <div className="fixed top-4 left-1/2 transform -translate-x-1/2 bg-red-600 text-white px-6 py-3 rounded-full shadow-lg z-50 animate-bounce">
          {errorMessage}
        </div>
      )}

      {/* 통합 확인 모달 */}
      {modalConfig.targetId && (
        <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50">
          <div className="bg-white p-6 rounded-xl shadow-2xl max-w-sm w-full mx-4">
            <h3 className="text-lg font-bold text-gray-900 mb-2">
              {modalConfig.type === 'close' ? '이력 관리를 종료하시겠습니까?' : '이력 데이터를 삭제하시겠습니까?'}
            </h3>
            <p className="text-sm text-gray-600 mb-6">
              {modalConfig.type === 'close' 
                ? '종료 후에는 데이터를 수정하거나 추가할 수 없습니다. 결과가 확정됩니다.'
                : '이 작업은 되돌릴 수 없으며, 모든 측정 데이터와 분석 내용이 영구적으로 삭제됩니다.'
              }
            </p>
            <div className="flex gap-3 justify-end">
              <button 
                onClick={() => setModalConfig({ type: null, targetId: null })}
                className="px-4 py-2 text-gray-600 hover:bg-gray-100 rounded-lg font-medium"
              >
                취소
              </button>
              <button 
                onClick={confirmAction}
                className={`px-4 py-2 text-white rounded-lg font-bold shadow-md
                  ${modalConfig.type === 'close' ? 'bg-blue-600 hover:bg-blue-700' : 'bg-red-600 hover:bg-red-700'}
                `}
              >
                {modalConfig.type === 'close' ? '확인 및 종료' : '영구 삭제'}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="max-w-7xl mx-auto space-y-6">
        <header className="flex items-center gap-3 mb-8">
           <div className="p-3 bg-blue-700 rounded-lg text-white">
             <ClipboardList size={28} />
           </div>
           <div>
             <h1 className="text-2xl font-bold text-gray-900">합성수지 품질 이력 관리</h1>
             <p className="text-gray-500 text-sm">Quality History Management System with Gemini AI</p>
           </div>
        </header>

        {view === 'dashboard' && renderDashboard()}
        {view === 'form' && renderForm()}
        {view === 'details' && renderDetails()}
      </div>
    </div>
  );
}